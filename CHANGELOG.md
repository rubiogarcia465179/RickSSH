# Changelog


## Unreleased

- **Right panel with three views: Files, Sessions, Transfers.** Files follows the terminal you are in; with several
  sessions on screen, chips (in the panes' colours) choose whose files are shown, and clicking a pane does the same.
  Sessions lists every saved session (click to jump to it or connect); "‹ Sessions" goes back to it from Files.
  Transfers keeps recent uploads and downloads. When hidden, a slim rail keeps the three views one click away.
- **Open in Visual Studio Code** button at the bottom of Files, for the selected folder or the one shown; also on a
  folder's right-click menu and in the top bar. (It used to be only in the pane title bar, hidden in single view.)
- The files panel now stays open with several sessions on screen; clickable path bar.
- **Import from MobaXterm:** SSH sessions with their folders, host, port, username, key and startup command.
- **Asked for a password only once, and only when opening a session:** a password typed at the server's prompt is now
  kept for the file browser and reconnects, and can be saved. Sessions are no longer reopened at startup unless
  turned back on in Settings.
- **Passwords aren't saved unless you choose to:** the save option in the password prompt is now off by default.
- **Resizable side panels:** drag the edges of the sessions and files panels, or double-click an edge to reset it.
- **Ctrl+B** shows and hides the files panel. It was Ctrl+Shift+S.
- **Status bar:** shows the address once, then the key exchange, cipher, host key type, server software and how long
  the session has been connected.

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
