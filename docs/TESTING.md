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
| Core unit tests | `dotnet test tests/RickSSH.Core.Tests` | 43 |
| Host unit tests | `dotnet test tests/RickSSH.Host.Tests` | 3 |
| Web unit tests | `cd web && npm test` | 15 |
| End-to-end | `tests/e2e/run-e2e.sh <n>` | 39 checks |
| Benchmark | `tools/RickSSH.Bench` | — |

## End-to-end harness

The E2E test drives the **real, published app** through the WebView2 DevTools protocol, against two throwaway OpenSSH servers (`scripts/test-sshd.sh`, no root, no system changes). It uses real key presses, real HTML5 drag-and-drop events, real clipboard content and real file drops. It covers:

- boot, session tabs, your IPs; double-click connect with post-quantum key exchange;
- the file browser opening and following `cd`; typing; folder tracking;
- keystroke latency; output throughput; typing latency while three panes flood;
- Ctrl+V of a file from the clipboard and dropping a file onto the terminal (both land in the shell's folder);
- duplicate, split view grouping by IP, dragging a session from the sidebar onto a pane, "+" quick open, dragging group headers, panes and tabs, free layout;
- multi-execution; session tabs isolating terminals; VS Code detection; a local tunnel carrying real traffic;
- keyboard shortcuts, maximize/restore, closing panes, `exit` + Enter to reconnect, the server killing connections (auto-reconnect);
- new folder, Ctrl+click multi-select and drag into a folder, folder into folder, session onto another tab, search, creating and editing a session in the editor (password saved), settings applied to all terminals;
- no JavaScript errors.

Host-key prompts are answered by the harness (a person does this in real use); the slow-answer case is covered by the benchmark with `RICKSSH_BENCH_TRUST_DELAY_MS=12000`.

The history of what these rounds found and fixed is in [PERFORMANCE.md](PERFORMANCE.md#what-testing-found-and-fixed).
