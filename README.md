<p align="center"><img src="docs/rickssh-icon.png" width="96" alt="RickSSH"></p>

<h1 align="center">RickSSH</h1>

<p align="center"><b>A fast SSH client for people who run many servers at once.</b><br>
Windows (x64 · ARM64) · Ubuntu · macOS</p>

![Four terminals side by side, grouped by server IP](docs/screenshots/split.png)

## Features

- **Sessions** in folders and top-level tabs (*Work, Home, Local, VPN*). Credentials are stored encrypted by the OS, so a double-click connects.
- **Terminals side by side like windows**, grouped automatically by server IP. Move them anywhere with Snap-style drag and drop.
- **Files** panel that follows your `cd`. Drop files on a terminal, or press **Ctrl+V**, to upload into the current folder.
- **Sessions that survive a lost connection**, instant typing on slow links, and a notice when a terminal needs you.
- **Local shells** beside your servers: PowerShell, Command Prompt, WSL.
- **SSH agent and security keys** (YubiKey...), pictures in the terminal, Shift+Enter in the programs that support it.
- **Encrypted sync** of your sessions between computers, through a folder you already share.
- **Multi-execution**, tunnels (-L, -R, -D), X11 forwarding, SSH bridges (jump hosts).
- **Open in VS Code** (Remote-SSH) on the selected server and folder.
- Your own IPs in the top-right corner. Themes for the app and the terminal. MobaXterm and `~/.ssh/config` import.

## Fast, measured

| | |
|---|---|
| Keystroke → echo (full UI path) | 0.5 ms median |
| New tab on a connected server | 2.6 ms |
| SFTP upload / download (512 MiB) | 444 / 773 MiB/s |

Snapdragon X Elite, Windows 11 ARM64. How it was measured: [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Security

Hybrid post-quantum key exchange first (`mlkem768x25519-sha256`). Host keys are pinned on first use. Secrets use the OS keystore and are never written to `sessions.json`. Nothing is installed on servers. Details: [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md).

## Build

Needs .NET 10 SDK and Node 22.

```bash
./build.sh            # Windows, from WSL: web UI, build and all tests
./build.sh publish    # self-contained RickSSH.exe
./build.sh install    # copy to %USERPROFILE%\RickSSH and add a desktop shortcut
```

In PowerShell: `./build.ps1 -Publish -Runtime win-x64`.
On Linux or macOS: `cd web && npm ci && npm run build`, then `dotnet publish src/RickSSH.Desktop -c Release -r linux-x64` (or `osx-arm64`). Linux needs `libwebkit2gtk-4.1-0`.

**Status:** Windows ARM64 is fully tested. Linux and macOS builds compile but are not yet tested.

## Docs

[User guide](docs/USER-GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) · [Design decisions](docs/DESIGN-DECISIONS.md) · [Cross-platform](docs/CROSS-PLATFORM.md) · [Testing](docs/TESTING.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security policy](SECURITY.md)

## License

[MIT](LICENSE) © 2026 Carlos Rick. Third-party components and their licenses: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
