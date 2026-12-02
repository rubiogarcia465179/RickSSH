# Changelog

## 0.1.0 (unreleased)

First version.

- Session manager: session tabs (Work, Home, Local, VPN, …), folders and subfolders, Explorer-style multi-select and drag and drop, search, import from `~/.ssh/config`, encrypted export/import.
- Connections: password, keys (file or vault), keyboard-interactive, gateways (chains), saved and live tunnels (-L, -R, -D), X11, auto-reconnect.
- Security: hybrid post-quantum key exchange first (ML-KEM-768 / NTRU Prime + X25519), legacy algorithms off by default, host key pinning (prompt outside the handshake), secrets in DPAPI / Keychain / Secret Service.
- Terminals: xterm.js WebGL, tabs, split view grouped by IP, drag-and-drop arrangement, free layout, duplicate and quick open, multi-execution, search, themes, configurable shortcuts.
- Files: SFTP browser following the shell's folder, drag-and-drop and Ctrl+V uploads to the current folder, downloads, copy to the system clipboard.
- VS Code Remote-SSH button; your IP addresses in the top-right corner.
- Windows (WPF + WebView2) and Linux/macOS (Photino) hosts sharing one engine and UI.
- Performance work: input priority, chunked rendering, flow control (see docs/PERFORMANCE.md).
