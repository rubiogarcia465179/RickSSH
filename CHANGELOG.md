# Changelog


## Unreleased

- **Fixed:** resizing a terminal at the moment its shell ended could show an error box ("Cannot access a disposed
  object") that held up the whole app; closing a terminal while the layout was moving could leave it half drawn.
- **Shells of this PC beside your servers** (Windows): PowerShell, Command Prompt and your WSL distributions are in the
  session opener (*+*, Ctrl+Shift+P) under *This computer*. A file dropped on one pastes its path.
- **SSH agent and hardware security keys:** a new login method uses the keys held by the Windows OpenSSH agent, Pageant
  0.77+, 1Password and other compatible agents, or `SSH_AUTH_SOCK` on Linux and macOS. FIDO2 keys (YubiKey...) work
  through the agent, and RickSSH tells you when to touch them.
- **Pictures in the terminal:** programs that draw Sixel or iTerm2 pictures (chafa, timg, matplotlib...) show them.
- **Shift+Enter, Ctrl+Enter, Ctrl+Tab... reach the programs that ask for them** (Kitty keyboard protocol, level 1, and
  xterm's modifyOtherKeys), also inside persistent sessions with tmux 3.2 or newer.
- **Sync sessions between computers** (Settings › Sessions): one encrypted file in a folder you already share
  (OneDrive, Dropbox, a network drive). Edits on two computers are joined session by session. Passwords and keys only
  if you ask.
- **Instant typing on slow connections:** when the server takes more than about 30 ms to answer, the letters you type
  show at once and its echo takes their place. Off for passwords (nothing shows until the server has echoed a letter),
  full-screen programs and programs that draw their own cursor. Settings › Terminal.
- **Sessions that survive a lost connection** (session editor › Advanced, needs `tmux` on the server): what is running
  keeps running, and reconnecting or opening the session again continues where you were. RickSSH uses its own tmux
  server, separate from yours. *Close* leaves it running; right-click › *End it on the server…* stops it.
- **"This terminal needs you":** a bell or a program's notification marks the tab, and while RickSSH is in the
  background shows a desktop notification and flashes the taskbar. Also for commands of 10 s or more.
- **Saved commands (Ctrl+Shift+S):** search, Enter, sent to the terminal or to all selected ones in multi-execution.
- **Asks before pasting several lines** where the shell would run them at once.
- **Save memory (off by default):** terminals not looked at for 10 minutes keep only their last 1,000 lines.
- **Pictures dropped or pasted (Ctrl+V) on a terminal reach the program running in it:** once uploaded, their full
  path on the server is pasted at the cursor (no Enter), so Claude Code and similar tools see the image. Other files
  only upload, as before.
- **Less work while you type and switch windows:** coming back to RickSSH no longer redraws every glyph of every
  terminal (only after a minute away, when the PC may have slept), the ERROR/WARN colouring skips lines without those
  words, and pasting a screenshot no longer holds up the window while it is packed as PNG.
- **Several SSH bridges per session**, with **+ Add bridge**: PC → bridge 1 → bridge 2 → … → device in one
  double-click. A bridge is a saved session or typed in place with its own user and password (kept encrypted, under
  the session: deleting or duplicating the session covers it). The editor shows the whole route. Older single-bridge
  sessions keep working and appear as bridge 1.
- **Double-click a file to edit it in your own VS Code** (with all your extensions): RickSSH copies it to this PC,
  opens it, and writes every save back to the server, keeping its owner and permissions. Works on servers without
  SFTP too (Junos routers), and nothing is installed on the server. Files over 20 MB still download; right-click ›
  *Edit in VS Code* does the same as the double-click. Without VS Code, the file opens in your default app.
- **Files on servers without SFTP** (Junos routers and other locked-down devices, nothing to change on them): when
  the server refuses SFTP, the files panel works over plain shell commands on a separate channel (`stat`, `mkdir`,
  `mv`, `rm`, `tar`), never typed into your terminal. Browse, drag and drop from your PC, move/copy between folders,
  rename, delete and download all work. SFTP is still used whenever the server offers it.
- **"Gateway" is now "SSH Bridge"** in the session editor, with a short explanation: reach a device through another
  saved session (for example a router behind a Raspberry Pi); bridges can chain.
- **Folder uploads several times faster, and they start at once.** On Linux and macOS servers the small files and
  folders of a drop go as one tar stream on the connection that is already open (no SFTP request per file; nothing
  installed on the server), while files over 8 MiB go by SFTP at the same time. Files are sent while the folder is
  still being read, and small files are read 8 at a time. Measured (local server): 2 001 small files 1.14 s → 0.13 s;
  with 4 × 16 MiB added 1.33 s → 0.26 s. Servers without tar use SFTP, now 8 files at a time. **Cancel** (× on the transfer, also in the status bar) stops at once
  and removes the half-sent file; a server error (no permission, disk full) shows in a moment instead of hanging.
- **Ctrl+B hides the left column** (Sessions / Files), like VS Code's side bar; the terminals take the whole width.
  Files ⇄ Sessions moved to **Ctrl+Shift+B**.
- **Double-click a tab to duplicate it** (another terminal on the same server, instant). Rename: F2 or right-click.
- **Files: move and copy between folders.** Drag files or folders onto a folder in the list, or onto a folder in the
  path bar (to go up); hold Ctrl to copy instead. **Ctrl+C / Ctrl+X, then Ctrl+V** in another folder copies or moves
  (also right-click › Copy / Cut / Paste, and *Paste into this folder*). The server does it itself (`cp`, rename),
  so it's instant and nothing is downloaded; pasting onto another server's files goes through this PC, with
  progress. "Copy to clipboard" (to paste in Explorer/Finder) is now right-click › *Copy to your computer*.
- **Session list in the style of the old Sessions panel** (owner's choice): group headings (folder paths, and tabs
  in All), bold names with `user@host`, and a one-click **connect** / **open**. Right-click menus, drag and drop,
  tabs, search and "my own order" work as before.
- **"New SSH session" button:** the small "+" in the tab bar is now a green, labelled button that stays in view
  however many tabs are open. It opens a panel titled "New SSH session": type user@host (Enter connects), pick a
  saved session, or "Create a saved session…" for the full editor (name, folder, key, tunnels).
- **.NET 10** (LTS, supported until November 2028) instead of .NET 9. Building needs the .NET 10 SDK.
- Tests: E2E and screenshot runs stop only the RickSSH they started, never yours. Screenshots redact the status
  bar even when it redraws during the shot.
- **Much lighter, nothing in the background:** the Windows window no longer uses WPF (a plain Win32 window hosts
  Edge's WebView2 directly). RickSSH.exe: ~110 MB → ~15 MB; the whole app at start: 259 → 145 MB; 12 terminals
  with full history: 671 → 424 MB. Ready in ~0.35 s (was ~0.50 s). The program folder is 238 → 146 MB.
- Edge runs one process less (its network service runs inside the browser process) and does no background
  networking (no component updates, no pings).
- History (scrollback) is 10 000 lines by default (was 20 000): half the memory. The old default is lowered too;
  a value you chose is kept.
- The SFTP channel is no longer opened in the background on connect; it opens when the Files view needs it.
  Server CPU/RAM/disk is read only while it is on screen (no timer otherwise).
- **Lighter:** RickSSH.exe uses ~110 MB instead of ~320 MB (WPF no longer creates a Direct3D device of its own; Edge
  draws the whole UI). Terminals you can't see stop drawing, and after 30 s hidden they give back their GPU renderer
  (it comes back when shown). Idle CPU with 12 terminals ≈ 1 % of one core. `tests/e2e/load.sh` measures it.
- **Start-up ≈ 0.50 s:** the JSON serializer is warmed up while Edge starts, so the UI's first call takes 9 ms
  instead of 26.
- **Faster:** the first connection starts while the terminal is still being built (310 → 220 ms to a local server),
  and Edge's engine starts in parallel with the window (start-up ≈ 0.52 s). `tests/e2e/perf.sh` measures both.
- **Easier to read:** secondary (grey) text meets WCAG AA (4.5:1) in every theme, even on hover and selected rows;
  the status bar labels, minimized and closed tabs are no longer faded further; 10 px labels are 11 px.
- **Plain error messages:** "The server refused the connection: is SSH running on that port?", "The server does not
  answer…", "Unknown host name…", "Wrong user name or password" instead of the system's text.
- **Design pass (said no to more):**
  - **No Transfers tab:** uploads and downloads show at the bottom of Files while they run; a failed one stays until
    dismissed. The Files tab and the status bar count running transfers.
  - **Settings** is titled just *Settings* (the name is in the window title); the version sits under the pages.
  - **First screen:** *New session*, *⚡ Quick connect* and *Import from MobaXterm* (the sidebar no longer repeats them).
  - **Quick open** help shortened to *Enter open · Esc close*.
  - **Multi-execution:** *All*/*None* are gone; click *N of M selected* to select all or none.
  - **Files path bar** drops whole folders from the left (*… / demo-home / projects*) instead of cutting a name.
- **Background tabs tell you when something happens:** a dot on the tab for new output, a ✓ (and a short notice)
  when a command of 5 s or more finished. Both clear when the terminal is on screen. The echo of what you typed and
  prompt redraws after a resize don't count.
- **Even layouts:** rows are as tall as what they hold (no tiny stacked panes next to a half-empty row), and closing or
  adding a terminal re-sizes only the parts around it; sizes you set elsewhere stay.
- The top-right **side by side** button is one toggle, lit while side by side (it used to look on when it was off).
- Documentation screenshots regenerated (files on the left, quick connect); the WSL address is redacted too.
- **Quick connect:** the ⚡ button above the session list (or Ctrl+Shift+P) takes `user@host`, `user@host:port`, an IP
  or a pasted `ssh -p 2222 user@host` and connects at once, without a saved session. It is not listed, not reopened
  at start, and no password is stored for it; right-click its title bar › *Save as session…* keeps it.
- **Nothing said twice (design pass):**
  - **One session list:** the files panel's own *Sessions* view (a second list with its own search) is gone; the left
    column's *Sessions* tab is the list.
  - **One files panel, on the left** like MobaXterm: the *File explorer: left/right* setting, the rail on the right edge,
    the panel's × and the files button at the top right are gone. The column's tabs and **Ctrl+B** switch Sessions ⇄ Files.
  - **No "Files of" chips:** click a terminal to see its files; a dot in the server's colour starts the path bar.
  - Title bars show the name and folder (the address is in the status bar and the tooltip); the status bar no longer
    repeats the folder, the server software (now in KEX's tooltip) or the uptime.
  - A second terminal on a connected server opens without a *Connecting to…* line (it is instant).
  - *follow terminal* is now *Follow*, so it fits on one line.
- **The name once:** "RickSSH" is in the window's title bar only; the session list starts with its buttons, and the
  empty workspace says *No open connections*.
- **The server's CPU, RAM and disk in the status bar** (Linux servers), like MobaXterm's footer: *CPU 12%  RAM 41%
  Disk 66%*, yellow from 75 % and red from 90 %; the tooltip gives cores, load and sizes. Read every 5 s from `/proc`
  and `df` on a separate channel of the same connection, only for the terminal you are looking at and only while the
  window is visible. Nothing is installed on the server. *Settings › Behavior* turns it off.
- **ERROR and WARN stand out:** *error, fatal, critical, failed, failure, panic* in red and *warn, warning* in yellow,
  in the terminal theme's colours. The text the server sent is not changed (a colour layer on top), and full-screen
  programs (vim, less, htop) are left alone. *Settings › Appearance* turns it off.
- **Reconnecting no longer moves the cursor to the top-left:** the terminal reset left the alternate screen even when
  it was not on it, which in xterm.js also restores a saved cursor, so new output overwrote old text.

- **Terminals behave like windows (Snap):** every terminal you open places itself side by side with the others,
  grouped by server IP, without pressing anything. Then you move it wherever you want: drag a title bar, a tab or a
  saved session onto a terminal, and an outline shows the half, quarter or place it will take before you let go.
  Once you move or resize something your layout is kept (also when you open a session from another session tab), and
  new terminals open beside their server's, never squeezing one below about 45 columns. **Maximize** (double-click a
  title bar, Ctrl+Shift+Enter or Ctrl+Shift+D) shows one at a time; **Minimize** (right-click a title bar) keeps it
  as a tab, and clicking the tab brings it back to the same place; **Arrange by server** (Ctrl+Shift+L) goes back to
  the automatic arrangement. Terminals glide to their new places (off with reduced motion). Split view, free layout, server group headers and filter chips are gone: one model instead
  of three. Side by side is now the default (existing settings are moved to it).
- **Less on screen (design pass):** a title bar is the server, the folder and ×; duplicate, open another session,
  files, VS Code, maximize and minimize are on its right-click menu. VS Code is one button, at the top right (it opens
  the folder selected in Files, or the one you are in). The Files view lost its bottom bar and the *‹ Sessions* link,
  which repeated the right-click menu and the Sessions tab.
- **One clear line when a connection drops:** *Connection lost: … Reconnecting in 1 s… (Enter: now)*, and when it
  gives up, *Could not reconnect. Press Enter to reconnect.* Notices erase leftover text below them, so nothing old
  is glued to their end.
- **One message at a time:** notifications appear in the bottom-right corner, one at a time, instead of stacking up
  over the middle of the window.
- **Hidden files hidden by default** in the Files view, like a file manager; the eye button or Ctrl+H shows them.
- **Font picker:** Settings › Appearance lists the monospace fonts installed on your computer (or *Other…* for your
  own), and line spacing is *Compact · Normal · Comfortable · Spacious* instead of a number.

- **Files on the left, like MobaXterm:** once you are connected, the left column shows the server's files in place
  of the session list (tabs *Sessions · Files · Transfers* on top), so the terminal gets the whole right side.
  Narrow panels hide the date column.
- **No more junk characters after the PC was idle:** a reconnected shell starts from clean terminal modes, so mouse
  tracking or focus reports left on by the old session (vim, tmux, Claude Code...) no longer type `[I`, `[O` or
  `[<35;..M` when you come back to the window. Characters are redrawn after sleep (the GPU can return a stale glyph
  atlas), and on a slow link the shell-integration line is kept hidden until the shell answers (up to 12 s instead of 2.5 s),
  instead of showing its echo.
- **Reconnects that keep trying:** a failed reconnect attempt used to end the 1/2/5/10/30 s ladder. Now it continues,
  and dropped sessions reconnect at once when the PC wakes up, the window gets focus or the network changes.
- **Typing works right after copy/paste from the right-click menu:** the menu kept the keyboard focus, so keys went
  nowhere until you clicked the terminal again. Focus now returns to where it was, and menu *Copy* clears the selection.
- **Drop photos from anywhere:** images dragged from a browser, WhatsApp, Outlook or the Photos app (files without a
  path on disk) are uploaded to the folder you are in, like files from Explorer. An image dragged out of a web page is
  downloaded and uploaded. Dropped text is typed into the terminal, like in a local terminal.
- **Files: Copy full path and Copy name:** the full path includes the file name, works with several files (one per
  line), and confirms what was copied.
- **Slimmer tab bar:** 30 px instead of 34, tabs as wide as their name, and the close button at the tab's right edge.

- **Calmer window (design pass):** session rows drop the server and key icons repeated on every row (saved
  credentials are in the row's tooltip), and session names line up with folder names. Session tabs show a count
  only for terminals running in *other* tabs, so the row fits on one line. "Open in Visual Studio Code" in the
  Files panel is now a normal button instead of the loudest thing on screen. The version moved from the status bar
  to the Settings title. Terminal scrollbars lost their arrow buttons.
- **Documentation screenshots without personal data:** `tests/e2e/docshots.sh` regenerates them from the real
  app and replaces the local user name, test folder and this PC's IP addresses with demo values.
- **Pasting looks finished at once:** bash 5.1+ and zsh 5.1+ (Ubuntu 22.04+, macOS) kept pasted text highlighted
  until the next key press, so the terminal looked stuck. Shell integration now turns that highlight off
  (`enable-active-region off`, `zle_highlight+=(paste:none)`), in the shell's memory only. Bracketed paste stays on,
  so a pasted command still waits for Enter.
- **Password logins that failed with "Permission denied (publickey)":** *Automatic* sessions also tried the default
  keys in `~/.ssh` and only used a password when one was saved, so servers that allow just `publickey,password`
  (Ubuntu 22.04+, many others) refused the key and the login ended before the password was asked. Now only the key
  set in the session is tried; without one the password is asked (once, optionally saved); a refused key falls
  back to the password. A server that accepts only keys gets a clear message.
- **Classify sessions into tabs:** select sessions under *All* (Ctrl/Shift+click) and use the new selection bar or
  the right-click menu: *Move to "Work"*, *Move to a new tab...*, *Take out of its tab*. Also for folders.
- Test harness: port 2224 (colourless prompt) is part of `scripts/test-sshd.sh`; the E2E uses a fixed session
  fixture and a clean iteration folder on every run; `RickSSH.Bench --auth-check` checks the login paths.
- **Coloured prompt on servers whose prompt has none** (macOS zsh, root on Ubuntu, …): `user@host` now shows in the
  terminal theme's prompt colour and the folder in blue, so the prompt stands out from the output and changes with
  the theme. Only in that terminal's memory; prompts that already have colours are untouched; can be turned off.
- **Terminal themes:** eight presets, each defined by three colours (background, text, user & prompt colour):
  Classic (default: white on black, green prompt), Midnight, Ocean, Amber, Violet, Solarized, Gruvbox, Paper, plus
  "Match app theme". Create your own with three colour pickers and live preview. The prompt colour is used for what
  servers print `user@host` in (ANSI green) and for the cursor. Older colour overrides become a custom theme.
- **App themes:** Settings › Appearance offers six themes (Midnight, Ocean, Forest, Sunset, Graphite, Daylight) for
  the whole window, with live preview, and a theme editor to create your own. The terminal follows the theme unless
  you choose a classic scheme. The Windows title bar turns light with light themes.
- **Settings in tabs:** Appearance, Terminal, Behavior, Shortcuts, Sessions. *Defaults* no longer closes the window.
- **Session list order:** A–Z, or your own order by drag and drop (before/after a session, or into a folder), with
  "Reset my order to A–Z".
- **Status bar:** shorter KEX (with "PQ") and Cipher; the host key type moved to the KEX tooltip; "folder tracking"
  removed; the least important details shrink first.
- **Install public key** also works on Windows servers (PowerShell; includes administrators_authorized_keys).
- Fixes: a black strip under every terminal; server colours no longer use red (kept for disconnected terminals,
  which now show a red dot); the password prompt names the right keystore on Linux and macOS; notifications no
  longer cover the files panel buttons.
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
