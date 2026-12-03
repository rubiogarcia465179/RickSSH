<p align="center"><img src="docs/rickssh-icon.png" width="96" alt="RickSSH"></p>

<h1 align="center">RickSSH</h1>

<p align="center"><b>A fast SSH client for people who run many servers at once.</b><br>
Saved sessions in folders and tabs · split view grouped by server IP · drag-and-drop files · post-quantum key exchange</p>

<p align="center">
Windows (x64 · ARM64) · Ubuntu (x64 · ARM64) · macOS (Intel · Apple Silicon)
</p>

![Split view: four terminals grouped by server IP](docs/screenshots/split.png)

---

## What it does

| | |
|---|---|
| **Session manager** | Saved sessions with name, host, user, port, auth method, keys, gateway, tunnels, X11 and advanced options. Organize them like File Explorer: folders and subfolders, Ctrl/Shift multi-select, drag into folders. |
| **Session tabs** | Top-level tabs such as *Work, Home, Local, VPN*. Each tab shows its own sessions **and its own open terminals**; the others keep running in the background. |
| **One double-click to connect** | Passwords, key passphrases and private keys are stored encrypted (Windows DPAPI, macOS Keychain, Linux Secret Service). Saved = no prompts. |
| **Tabs and split view** | Every connection is a tab. Split view shows them all, **grouped automatically by server IP**. Add, duplicate or close panes at any time; the layout re-flows without restarting anything. |
| **Arrange by drag and drop** | Drag a pane by its title bar, a server group by its header, a tab in the tab bar, or a session from the sidebar onto the screen. *Free layout* lifts the grouping. |
| **Files** | A right panel with **Files · Sessions · Transfers**. Files follows your `cd`; with several sessions on screen, chips pick whose files you see. Right-click to download, drag files in to upload. Drop files on a terminal or press **Ctrl+V** with files (or a screenshot) on the clipboard: they land in the folder you are in. |
| **Multi-execution** | Run a command on many terminals at once, or mirror live typing to all selected ones. |
| **Tunnels** | Local (-L), remote (-R) and dynamic SOCKS (-D), saved per session or started live. X11 forwarding. Jump hosts (chains allowed). |
| **VS Code** | Select a folder in Files and click **Open in Visual Studio Code**: VS Code Remote-SSH opens on that server, in that folder. |
| **Your IPs** | This computer's addresses (LAN, Wi-Fi, VPN) in the top-right corner, click to copy. |
| **Terminal** | GPU-rendered (xterm.js WebGL), fonts, search, configurable shortcuts, copy-on-select, OSC 52 clipboard, Unicode 11. |
| **Themes** | Six app themes (Midnight, Ocean, Forest, Sunset, Graphite, Daylight) for the whole window, and eight terminal themes defined by three colours (background, text, user/prompt); the default terminal is classic white on black with a green prompt. Create your own of both. |

![Quick open: type a few letters, Enter opens the session next to the current pane](docs/screenshots/quickopen.png)

## Fast, measured

Numbers from the real code paths (Snapdragon X Elite, Windows 11 ARM64, server: OpenSSH 9.6 in WSL2), see [docs/PERFORMANCE.md](docs/PERFORMANCE.md):

| | |
|---|---|
| Keystroke → echo on screen (full UI path) | **0.5 ms** median, 1.1 ms p95 |
| Same, while 3 other panes each print 40 MB | **0.5 ms** median, 11 ms p95 |
| Keystroke → echo (SSH engine only) | 0.26 ms median |
| New tab on an already connected server | **2.6 ms** (new channel on the same connection) |
| Terminal output | ~54 MiB/s = the server's pty limit (OpenSSH's own client: ~58 MiB/s) |
| SFTP upload / download (512 MiB) | **444 / 773 MiB/s** |
| Reconnect after the server drops the connection | 1.2 s, automatic |

## Security in one paragraph

SSH-2 with **hybrid post-quantum key exchange first** (`mlkem768x25519-sha256`, `sntrup761x25519-sha512`), Ed25519 host keys, AES-GCM/ChaCha20-Poly1305; SHA-1, CBC and DSA are off unless a session allows legacy algorithms. Host keys are trusted on first use and pinned; a changed key is a hard stop. Secrets are encrypted with the OS keystore and never written to `sessions.json`. Exports use PBKDF2 (600k) + AES-256-GCM. Full explanation, written to learn from: **[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md)**.

## Get it

**Windows**: build and install from WSL (Windows .NET 9 SDK + Node on the Windows side):

```bash
./build.sh            # web UI + build + all tests
./build.sh publish    # self-contained RickSSH.exe for this PC (win-arm64 or win-x64)
./build.sh install    # copies it to %USERPROFILE%\RickSSH and adds a desktop shortcut
```

or natively in PowerShell: `./build.ps1 -Publish -Runtime win-x64`.

**Ubuntu / macOS**: `dotnet publish src/RickSSH.Desktop -c Release -r linux-x64` (or `linux-arm64`, `osx-arm64`, `osx-x64`) after `cd web && npm ci && npm run build`. Runtime needs on Linux: WebKitGTK (`sudo apt install libwebkit2gtk-4.1-0`), optionally `wl-clipboard` or `xclip`, and `libsecret-tools`. See [docs/CROSS-PLATFORM.md](docs/CROSS-PLATFORM.md).

Nothing is installed on the servers, and nothing outside RickSSH's own data folder is changed on your computer.

## Documentation

| | |
|---|---|
| [User guide](docs/USER-GUIDE.md) | Every feature, workflows, keyboard shortcuts |
| [Architecture](docs/ARCHITECTURE.md) | Components, data paths and diagrams |
| [Performance](docs/PERFORMANCE.md) | How it is fast, how it was measured, what was fixed |
| [Security model](docs/SECURITY-MODEL.md) | SSH protocol, algorithms, PQC, credential storage, threat model |
| [Design decisions](docs/DESIGN-DECISIONS.md) | Why each technology and trade-off was chosen |
| [Cross-platform](docs/CROSS-PLATFORM.md) | Hosts per OS, build and runtime requirements, status |
| [Testing](docs/TESTING.md) | Unit tests, end-to-end harness, benchmark |

## Repository layout

```
src/RickSSH.Core      SSH engine: sessions, vault, known hosts, terminals, SFTP, tunnels (on SSH.NET)
src/RickSSH.Host      Platform-neutral bridge between the UI and the engine
src/RickSSH.App       Windows host: WPF + WebView2
src/RickSSH.Desktop   Linux/macOS host: Photino (WebKitGTK / WKWebView)
web/                  The UI: TypeScript + xterm.js (no framework), built with Vite
tests/                xUnit (Core, Host), Vitest (web), end-to-end harness
tools/RickSSH.Bench   Latency/throughput benchmark against a real server
scripts/              Throwaway test SSH servers
docs/                 Documentation
```

## License

MIT, see [LICENSE](LICENSE). RickSSH builds on [SSH.NET](https://github.com/sshnet/SSH.NET) (MIT), [xterm.js](https://github.com/xtermjs/xterm.js) (MIT), [Photino.NET](https://github.com/tryphotino/photino.NET) (Apache-2.0) and Microsoft WebView2.
