# Performance: how RickSSH is fast, and how that was measured

The goal: typing feels instant, output is never the bottleneck, and many terminals never slow each other down. Every number below was measured on the real code paths, not estimated.

**Setup:** Snapdragon X Elite (Windows 11 ARM64, native ARM64 build), server OpenSSH 9.6 in WSL2 on the same PC (so network latency is ~0 and the numbers show RickSSH's own overhead). On a real network, add the network round-trip time.

## Results

### Engine (tools/RickSSH.Bench: SessionManager → SSH.NET → server, no UI)

| Measurement | Result |
|---|---|
| Connect (TCP + post-quantum key exchange + auth + shell channel) | ~590 ms first time (includes .NET JIT warm-up); ~300 ms in the app |
| Key exchange / host key / cipher negotiated | `sntrup761x25519-sha512` (PQ hybrid) / `ssh-ed25519` / `aes128-gcm@openssh.com` |
| Second tab on the same server | **2.6 ms** |
| Keystroke echo round trip | **0.26 ms** p50 · 0.45 ms p95 · 0.76 ms p99 |
| Terminal output, 512 MiB | **54 MiB/s**; OpenSSH's own `ssh -tt` on the same server: 58 MiB/s. Without a pty: 380 MiB/s, so the limit is the server's pty (kernel), not RickSSH. |
| SFTP upload, 512 MiB | **444 MiB/s** |
| SFTP download, 512 MiB | **773 MiB/s** |

### Full app (tests/e2e: real clicks and keys through WebView2, .NET, SSH and back to pixels)

| Measurement | Result |
|---|---|
| Keystroke → echo parsed on screen | **0.5 ms** p50 · 1.1 ms p95 |
| Same, while 3 other panes each print 40 MB | **0.6 ms** p50 · 7 ms p95 |
| Output fully parsed by xterm.js (one pane, 64 MiB) | 22–31 MiB/s (browser rendering limit) |
| Duplicate a terminal until its prompt is on screen | 58–76 ms |
| Reconnect after the server drops the connection | 1.2 s (automatic) |
| Double-click → connected (local server) | ~220 ms |
| App start → window ready (`tests/e2e/perf.sh`) | ~0.35 s |
| Memory, whole app (`tests/e2e/load.sh`): empty · 12 terminals with full history | 145 MB · 424 MB |
| Idle CPU with 12 terminals | under 1 % of one core |

## Where the speed comes from

```mermaid
flowchart LR
    subgraph Input["Keystroke path"]
        I1["xterm onData"] --> I2["string message<br/>(no JSON)"] --> I3["lock-free queue"] --> I4["writer: burst → 1 packet"]
    end
    subgraph Output["Output path"]
        O1["reader thread<br/>per terminal"] --> O2["batch only what is<br/>already buffered"] --> O3["one UI turn<br/>small frames first"] --> O4["chunked feed<br/>into xterm.js"] --> O5["WebGL render"]
        O5 -. "acks (flow control)" .-> O1
    end
```

| Technique | Effect |
|---|---|
| Native ARM64/x64 build, ReadyToRun, tiered PGO, self-contained | Fast startup, no emulation on ARM PCs |
| Stores load in parallel with WebView2 startup | Window appears sooner |
| One SSH connection per server, one channel per tab | New tabs in ~3 ms instead of a full handshake |
| SFTP connection opened in the background at login | First drag-and-drop does not wait for a handshake |
| Host name resolved once; the IP is reused | No double DNS lookups; IP drives split-view grouping |
| AES-GCM first (hardware AES), ChaCha20 next; no compression on fast links | Cipher is never the bottleneck |
| TCP_NODELAY (SSH.NET), keep-alives | No Nagle delay on keystrokes; dead links detected |
| Dedicated reader thread per terminal; drain already-buffered data before posting | Zero added latency when idle, large batches under load |
| Stateful UTF-8 decoding in the reader thread | Multi-byte characters split across packets are handled off the UI thread |
| Hot-path messages are plain strings with a control-char prefix | No JSON encode/parse per keystroke or output frame |
| OutputHub: one queued UI turn, small frames first, bounded slices, input-level priority | Output never starves keystroke handling |
| Chunked feeding of xterm.js (256 K, 32 K for background panes right after typing) | No big backlog inside the terminal renderer |
| Input priority: other panes wait ≤50 ms after you type | Your echo is drawn first, even during floods |
| Flow control with acks (1 M high / 256 K low watermark) | A runaway `cat` cannot freeze the UI; Ctrl+C still works |
| xterm.js WebGL renderer (DOM fallback beyond 12 terminals) | GPU rendering; browsers cap live WebGL contexts at ~16 |
| Terminals are re-parented, never recreated, on layout changes | Adding panes in split view is instant and keeps scrollback |
| Resize to the server debounced (60 ms) | Dragging the window does not flood the server with resizes |
| SFTP: SSH.NET pipelined transfers, 256 KiB requests, 4 files in parallel, 1 MiB disk buffers | Hundreds of MiB/s; folders of small files are not per-file-latency bound |
| WebView2 flags: no background timer throttling, no renderer backgrounding, no occlusion tracking | Terminals keep up even when the window is behind others |

## What testing found and fixed

The end-to-end harness was run in more than ten rounds, each time looking for problems and fixing them. The performance-relevant findings:

| Round | Finding | Cause | Fix | Result |
|---|---|---|---|---|
| 5 | Typing lagged **135 ms** while 3 panes flooded | Output was posted at the UI thread's highest priority and starved the window messages carrying keystrokes; each terminal could queue ~1 MB ahead of an echo | Input-level priority, small frames first, bounded slices | 30 ms |
| 7 | Still 30 ms | xterm.js parsing other panes' backlog | Input priority gate (other panes wait ≤50 ms after typing) | 1.4 ms p50 |
| 8 | Single-pane throughput halved | The 64 K-per-turn slice capped throughput at turns/second | Feed xterm.js in chunks from a UI-side queue; 256 K host slices | 0.5 ms p50 under flood |
| 10–11 | p95 under flood 27 ms with big chunks | A 256 K chunk in progress cannot be interrupted | Adaptive chunks: 32 K for background panes for 1 s after typing | 0.5 ms p50, 11 ms p95, throughput kept |
| 5 | No auto-reconnect when the server dropped the connection | A dead transport looked like a normal `exit` | Check the transport when a channel ends | Reconnects in 1.2 s |

## Reproduce

```bash
scripts/test-sshd.sh                                   # throwaway servers on :2222 / :2223
dotnet run -c Release --project tools/RickSSH.Bench -- 127.0.0.1 2222 $USER .test-sshd/client_ed25519 512
ssh -tt -p 2222 -i .test-sshd/client_ed25519 $USER@127.0.0.1 "head -c 512M /dev/zero | tr '\0' x" > /dev/null   # OpenSSH reference
tests/e2e/run-e2e.sh 1                                 # full-app numbers (Windows)
```
