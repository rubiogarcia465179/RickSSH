# Cross-platform

```mermaid
flowchart TB
    subgraph Shared["Shared (identical on every OS)"]
        UI["web/ — UI"]
        BR["RickSSH.Host — bridge"]
        CORE["RickSSH.Core — SSH engine"]
    end
    subgraph Win["Windows x64 / ARM64"]
        W1["RickSSH.App (Win32 window)"] --> W2["WebView2 (Edge)"]
        W1 --> W3["DPAPI · Win32 clipboard & dialogs"]
    end
    subgraph Nix["Linux x64 / ARM64 · macOS x64 / ARM64"]
        P1["RickSSH.Desktop (Photino)"] --> P2["WebKitGTK / WKWebView"]
        P1 --> P3["Secret Service / Keychain · wl-clipboard, xclip / pbcopy, JXA"]
    end
    Shared --> W1
    Shared --> P1
```

**The remote side does not matter.** RickSSH speaks standard SSH-2 and SFTP to any server (Linux, BSD, macOS, Windows OpenSSH, network devices). The only server-dependent extra is folder tracking, which needs bash or zsh; post-quantum key exchange needs OpenSSH 8.5+.

## Builds

| Target | Host project | Command | Output |
|---|---|---|---|
| Windows ARM64 | RickSSH.App | `./build.sh publish win-arm64` | `RickSSH.exe` (self-contained) |
| Windows x64 | RickSSH.App | `./build.sh publish win-x64` | `RickSSH.exe` |
| Linux x64 / ARM64 | RickSSH.Desktop | `dotnet publish src/RickSSH.Desktop -c Release -r linux-x64` (`linux-arm64`) | `rickssh` (ELF) |
| macOS Apple Silicon / Intel | RickSSH.Desktop | `dotnet publish src/RickSSH.Desktop -c Release -r osx-arm64` (`osx-x64`) | `rickssh` (Mach-O) |

Build the UI first (`cd web && npm ci && npm run build`); both hosts copy `src/RickSSH.App/wwwroot`. CI builds all six targets ([.github/workflows/ci.yml](../.github/workflows/ci.yml)).

## Runtime requirements

| OS | Required | Optional |
|---|---|---|
| Windows 10/11 | WebView2 runtime (built into Windows 11) | VcXsrv/X410 for X11, VS Code |
| Ubuntu/Debian | `libwebkit2gtk-4.1-0` | `libsecret-tools` (keyring), `wl-clipboard` or `xclip` (clipboard), VS Code |
| macOS 12+ | nothing (WKWebView, Keychain, pbcopy are built in) | XQuartz for X11, VS Code |

## Differences between platforms

| Feature | Windows | Linux | macOS |
|---|---|---|---|
| Drag files in | real paths | real paths (`text/uri-list`) | bytes streamed (1 MiB chunks) |
| Paste files / screenshot (Ctrl+V) | yes | yes (wl-clipboard / xclip) | yes (JXA) |
| Copy remote files to clipboard | yes | yes (`text/uri-list`) | yes |
| Vault | DPAPI | AES-256-GCM, key in Secret Service (fallback: 0600 file) | AES-256-GCM, key in Keychain |
| Window | Win32, dark title bar | GTK | Cocoa |

## Status

| Target | Built | Unit tests | Run and end-to-end tested |
|---|---|---|---|
| Windows ARM64 | yes | yes | **yes** (11 test rounds, benchmark) |
| Windows x64 | yes | yes (same code) | not yet on x64 hardware |
| Linux x64 / ARM64 | yes (ELF binaries) | Core is OS-neutral | not yet: needs WebKitGTK installed on the test machine |
| macOS arm64 / x64 | yes (Mach-O binaries) | Core is OS-neutral | not yet: needs a Mac (and signing/notarization for distribution) |
