# Design decisions

Each decision lists the options considered, what was chosen, and why. Format: lightweight ADRs.

## ADR-1: Engine in .NET on SSH.NET (not a custom SSH stack, not spawning ssh.exe)

- **Options:** write SSH ourselves; drive the system `ssh.exe` through a pseudo-console; Rust (russh); Node (ssh2); .NET with SSH.NET.
- **Chosen:** .NET 10 (LTS, supported until November 2028) + SSH.NET 2026. Moved from .NET 9 on 2026-12-06.
- **Why:** you asked to "use existing SSH libraries and modify as little code as possible". SSH.NET is mature, MIT licensed, unmodified here, and supports everything needed: shell channels with resize, SFTP with pipelining, local/remote/dynamic forwarding, keyboard-interactive, Ed25519/ECDSA/RSA keys, AES-GCM/ChaCha20, and **post-quantum hybrid key exchange** (ML-KEM-768 and NTRU Prime). Driving `ssh.exe` would add a pseudo-console layer (latency, mangled sequences), separate connections for SFTP, and fragile password automation. The .NET 9 SDK was already on the build machine, so the result could be built, tested and measured immediately; native ARM64 builds matter on Snapdragon PCs.

## ADR-2: UI as a local web page with xterm.js, hosted in a native web view

- **Options:** native WPF/WinUI terminal control; Electron; Tauri; a web view hosted by .NET.
- **Chosen:** xterm.js (WebGL renderer) in WebView2 on Windows and Photino (WebKitGTK/WKWebView) on Linux/macOS, driven by .NET.
- **Why:** xterm.js is the terminal VS Code uses, GPU-rendered and complete (Unicode, search, links, OSC 52). One UI codebase serves three operating systems. WebView2 is part of Windows 11, so nothing extra is installed (Electron would ship a whole browser). WebView2 is also the only web view that hands the host **real file paths** on drag-and-drop, which keeps uploads zero-copy on Windows.

## ADR-3: No UI framework

- **Chosen:** plain TypeScript with a tiny `h()` DOM helper.
- **Why:** fewer moving parts on the hot paths, a ~160 KB gzipped bundle, explicit control of when the DOM changes (split view re-parents terminal elements; a framework re-render could recreate them).

## ADR-4: One connection per server, one channel per tab

- **Why:** a new tab costs one round trip (~3 ms locally) instead of a full handshake. Falls back to a separate connection when the server's `MaxSessions` is reached, or when a session asks for it.

## ADR-5: Split view grouped by IP, computed by a pure function

- **Why:** you asked for new windows to be organized automatically per IP and for adding windows in split view to work without issues. A pure `autoLayout()` is testable, deterministic, and lets the workspace move existing elements instead of rebuilding them. Manual arrangement (drag and drop, free layout) is layered on top as an order, not a different engine.

## ADR-6: Folder tracking by in-memory shell integration (OSC 7)

- **Options:** guess the folder from SFTP; read `/proc/<pid>/cwd` (needs the shell's PID); edit the server's `.bashrc`; type a one-line function into the live shell.
- **Chosen:** the one-line function, hidden from the screen, only for Unix OpenSSH servers in Auto mode, with a timeout fallback.
- **Why:** "modify as little as possible on the remote": nothing is written to the server. It is what makes "drop/paste files and they land where I am" work.

## ADR-7: Secrets in the OS keystore, no master password by default

- **Why:** "opening a session is automatic once the credentials are loaded". DPAPI / Keychain / Secret Service protect secrets as well as your OS login does, with zero prompts. Each secret is encrypted separately; `sessions.json` never contains one. Trade-offs in [SECURITY-MODEL.md](SECURITY-MODEL.md#7-secrets-at-rest-the-vault).

## ADR-8: Own known-hosts store

- **Why:** "on the local device, just modify the app code, not other code in the host": RickSSH never edits `~/.ssh/known_hosts` or `~/.ssh/config`.

## ADR-9: Host key questions outside the handshake

- **Why:** found in testing: asking inside the handshake let SSH.NET's 10 s timeout expire while the user read the fingerprint. Rejecting, asking, pinning and reconnecting costs one extra handshake on the first connection only.

## ADR-10: Post-quantum first, legacy off

- **Why:** harvest-now-decrypt-later is a real risk for long-lived secrets typed into shells; hybrids cost a few kilobytes per handshake and are never weaker than X25519. Legacy algorithms stay available per session for old devices.

## ADR-11: X11 via remote port forwarding

- **Why:** SSH.NET has no X11 channel API. A remote forward of the display port plus `DISPLAY` gives the same result without patching the library. Caveat documented (no X auth cookie).

## ADR-12: Two native hosts behind one interface

- **Chosen:** `IHostPlatform` with `Win32Platform` (Windows) and `PhotinoPlatform` (Linux/macOS).
- **Why:** Windows gets the best web view (WebView2, file paths on drop, Win32 clipboard incl. files and images); Linux/macOS get a light native window (no bundled browser) with the same UI, bridge and engine. Clipboard on Linux/macOS uses the OS's own tools rather than native bindings, which keeps the app free of per-distro native code.

## ADR-13: Flow control + input priority instead of a fixed frame rate

- **Why:** measured. A fixed output frame rate adds latency when idle; pure flow control left 135 ms typing lag under floods. The combination in [PERFORMANCE.md](PERFORMANCE.md) gives 0.5 ms idle and under load.

## ADR-14: The Windows window has no UI framework

- **Options:** WPF hosting the WebView2 control (the first version); WinForms; a plain Win32 window.
- **Chosen:** a plain Win32 window (`src/RickSSH.App/Win32`): one window class, a message loop that runs queued UI work in 8 ms slices and yields to keyboard and mouse input, Win32 clipboard, the Explorer Open/Save dialogs through COM.
- **Why:** measured. WPF drew nothing (Edge renders the whole page) yet kept ~100 MB in RickSSH.exe and added ~150 ms to start-up. Without it RickSSH.exe uses ~15 MB, the window is ready in ~0.35 s instead of ~0.50 s, and the program folder is 90 MB smaller. Typing during floods stays under 1 ms (p50).

## ADR-15: Local echo is drawn over the terminal, never written into it

- **Options:** write predicted letters into xterm.js and undo them (what Mosh does with its own screen model); draw them on a layer above.
- **Chosen:** a layer above (`web/src/localEcho.ts`), shown only after the server has echoed a letter where it was expected.
- **Why:** a wrong guess disappears with the layer and can't corrupt the screen or the scrollback. Waiting for one real echo per line is what keeps passwords hidden.

## ADR-16: Persistent sessions with a private, invisible tmux

- **Options:** a helper on the server; Mosh; the user's own tmux; a separate tmux server.
- **Chosen:** `tmux -L rickssh -f /dev/null`, without status bar, prefix or alternate screen, started by the same in-memory line as folder tracking.
- **Why:** nothing is installed or written on the server, and the user's tmux is not touched. tmux keeps OSC 7 to itself, so the folder is asked with `display-message` on a separate channel. If tmux is missing the session works as a normal one and says so.

## ADR-17: Sync through a file in a folder the user already shares

- **Options:** a RickSSH server with accounts; Git; a cloud provider's API; one encrypted file in any shared folder.
- **Chosen:** the file (`src/RickSSH.Core/Sync`). Each session, folder, tab and secret has its own time stamp, the newest wins, and deletions are written down.
- **Why:** no service to run or trust. With stamps per item, edits to different sessions are both kept. Because only a written deletion deletes, an old copy brought back by the cloud service can't remove sessions.

## ADR-18: Keys programs ask for are encoded beside xterm.js

- **Options:** wait for xterm.js; fork it; send Shift+Enter as a fixed sequence always; implement the protocols in its key handler.
- **Chosen:** `web/src/keyboard.ts`: Kitty level 1 and modifyOtherKeys, only while a program asks. Everything else stays with xterm.js.
- **Why:** a fixed sequence would break programs that don't expect it. The state is cleared at every shell prompt, so a program that crashed can't leave Ctrl+C broken.
