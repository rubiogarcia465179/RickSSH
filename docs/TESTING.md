# Testing

```mermaid
flowchart LR
    U1["xUnit: RickSSH.Core.Tests<br/>store, tabs, vault, known hosts, keys,<br/>export, OSC 7, shell integration, PQ policy"] --> CI
    U2["xUnit: RickSSH.Host.Tests<br/>VS Code URIs"] --> CI
    U3["Vitest: web/<br/>split layout, shortcuts"] --> CI
    E["E2E: tests/e2e<br/>real app, real SSH servers"] --> M["manual / local"]
    B["Bench: tools/RickSSH.Bench<br/>latency + throughput"] --> M
    CI["GitHub Actions"]
```

| Suite | Run | Count |
|---|---|---|
| Core unit tests | `dotnet test tests/RickSSH.Core.Tests` | 117 |
| Host unit tests | `dotnet test tests/RickSSH.Host.Tests` | 14 |
| Web unit tests | `cd web && npm test` | 71 |
| End-to-end | `tests/e2e/run-e2e.sh <n>` | 59 checks |
| Newer features | `tests/e2e/run-features.sh` | 17 checks: persistent sessions, keys, pictures, SSH agent, local shells, sync |
| Benchmark | `tools/RickSSH.Bench` | — |
| Login paths | `RickSSH.Bench --auth-check <host> <port> <user> <password> [refused-key]` | 5 cases |

## End-to-end harness

`tests/e2e/make-fixture.sh` prepares the published build (portable mode, demo sessions, test files); run it once after `./build.sh publish` and `scripts/test-sshd.sh`. If the app gives no sign of life for 10 seconds the run stops (exit code 3) and prints the text of any error box it is showing.

The E2E test drives the **real, published app** through the WebView2 DevTools protocol, against three throwaway OpenSSH servers (`scripts/test-sshd.sh`: :2222 normal, :2223 demo prompt, :2224 colourless prompt; no root, no system changes). It uses real key presses, real HTML5 drag-and-drop events, real clipboard content and real file drops. It covers:

- boot, session tabs, your IPs; double-click connect with post-quantum key exchange;
- the file browser opening and following `cd`; typing; folder tracking;
- keystroke latency; output throughput; typing latency while three panes flood;
- Ctrl+V of a file from the clipboard and dropping a file onto the terminal (both land in the shell's folder);
- duplicate, split view grouping by IP, dragging a session from the sidebar onto a pane, "+" quick open, dragging group headers, panes and tabs, free layout;
- multi-execution; session tabs isolating terminals; VS Code detection; a local tunnel carrying real traffic;
- keyboard shortcuts, maximize/restore, closing panes, `exit` + Enter to reconnect, the server killing connections (auto-reconnect);
- new folder, Ctrl+click multi-select and drag into a folder, folder into folder, session onto another tab, selecting under *All* and *Move to tab* from the selection bar, search, creating and editing a session in the editor (password saved), settings applied to all terminals;
- no JavaScript errors.

**Login paths** (`--auth-check`): run against a server that allows only `publickey,password` like Ubuntu 22.04+ (e.g. a throwaway `alpine` container with `KbdInteractiveAuthentication no`). It checks that an *Automatic* session without a key asks for the password once, a saved password needs no prompt, a refused key falls back to the password, and the *Password* method asks once.

Host-key prompts are answered by the harness (a person does this in real use); the slow-answer case is covered by the benchmark with `RICKSSH_BENCH_TRUST_DELAY_MS=12000`.

**Documentation screenshots:** `tests/e2e/docshots.sh` (same setup as the E2E run) regenerates `docs/screenshots` from the real app, one fresh launch per phase. Your user name, the test folder and this PC's IP addresses are replaced with demo values before each capture; review the pictures before committing them.

The history of what these rounds found and fixed is in [PERFORMANCE.md](PERFORMANCE.md#what-testing-found-and-fixed).
