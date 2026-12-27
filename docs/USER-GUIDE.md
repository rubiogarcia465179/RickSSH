# RickSSH user guide

- [1. Install](#1-install)
- [2. First start: your first session](#2-first-start-your-first-session)
- [3. Organize sessions: tabs and folders](#3-organize-sessions-tabs-and-folders)
- [4. Connect](#4-connect)
- [5. Many terminals: side by side, like windows](#5-many-terminals-side-by-side-like-windows)
- [6. The left column: Sessions and Files](#6-the-left-column-sessions-and-files)
- [7. Copy and paste](#7-copy-and-paste)
- [8. Run a command on many servers](#8-run-a-command-on-many-servers)
- [9. Open the folder in VS Code](#9-open-the-folder-in-vs-code)
- [10. Tunnels, X11 and SSH bridges](#10-tunnels-x11-and-ssh-bridges)
- [11. Keys: generate, import, install](#11-keys-generate-import-install)
- [12. Settings and appearance](#12-settings-and-appearance)
- [13. Import, export, backup](#13-import-export-backup)
- [14. Keyboard shortcuts](#14-keyboard-shortcuts)
- [15. Troubleshooting](#15-troubleshooting)

---

## 1. Install

RickSSH runs on your computer only. **Nothing is installed on your servers**: it works with any standard SSH server (Linux, macOS, BSD, Windows OpenSSH, routers and switches).

### Windows 10 / 11 (x64 or ARM64)

1. Download `RickSSH-win-arm64.zip` (Snapdragon / ARM PCs) or `RickSSH-win-x64.zip` (Intel / AMD) from the project's Releases page.
   *Not sure which?* Settings › System › About › *System type*.
2. Unzip it anywhere, for example `C:\Users\<you>\RickSSH`.
3. Double-click `RickSSH.exe`. To pin it: right-click › *Show more options* › *Send to* › *Desktop (create shortcut)*, or *Pin to Start*.
4. The first time, Windows SmartScreen may say "Windows protected your PC" because the build is not code-signed yet: click **More info › Run anyway**.

Requirements: none to install. RickSSH is self-contained (it carries its own .NET runtime), and the Microsoft Edge WebView2 runtime it uses is part of Windows 11 (on Windows 10 it comes with Edge; if it is missing, Windows offers it).

**Portable mode:** put an empty file named `portable.flag` next to `RickSSH.exe` and all data (sessions, settings, vault) is kept in a `data` folder beside it, for example on a USB stick. Note that saved passwords stay readable only by the same Windows user on the same PC.

**Uninstall:** delete the folder (and the shortcut). Your data is in `%APPDATA%\RickSSH` and `%LOCALAPPDATA%\RickSSH`; delete them too to remove saved sessions and passwords.

### Ubuntu / Debian (x64 or ARM64)

```bash
sudo apt install libwebkit2gtk-4.1-0 libsecret-tools wl-clipboard xclip   # web view, keyring, clipboard
tar xf RickSSH-linux-x64.tar.gz -C ~/.local/opt/rickssh                     # or linux-arm64
~/.local/opt/rickssh/rickssh
```

Optional menu entry: create `~/.local/share/applications/rickssh.desktop` with `Exec=$HOME/.local/opt/rickssh/rickssh` and `Icon=$HOME/.local/opt/rickssh/rickssh.png`.

### macOS (Apple Silicon or Intel)

1. Download `RickSSH-osx-arm64.tar.gz` (M1/M2/M3/M4…) or `RickSSH-osx-x64.tar.gz` (Intel) and extract it.
2. Run `rickssh`. The build is not notarized yet, so the first time: right-click › **Open** › **Open** (or `xattr -d com.apple.quarantine rickssh`).

Building from source instead: see the [README](../README.md#get-it).

## 2. First start: your first session

The first screen offers three ways in: **New session**, **⚡ Quick connect** (type `user@host` and go, nothing saved) and **Import from MobaXterm** (your saved sessions and folders).

![The session editor](screenshots/editor.png)

1. Click **+** at the top of the sidebar (or press **Ctrl+Shift+N**).
2. **General:** a name (`web-01`), the host name or IP, the port (22) and the username. Pick a session tab and folder if you like.
3. **Authentication:** choose how to log in.
   - *Password:* type it and it is saved encrypted for your account only. Next time, a double-click connects without asking.
   - *Key:* choose a key file, import one into the vault, or **Generate new key**.
   - *Automatic* (default): uses the session's key if you set one, otherwise the password (asked once, saved if you tick *Save*). If the key is refused, RickSSH asks for the password instead. Keys in your `~/.ssh` folder are only used when you pick one here.
4. Click **Save and connect**.

![Authentication page](screenshots/editor-auth.png)

The first time you connect to a server, RickSSH shows its **fingerprint** and asks whether to trust it. This protects you from connecting to an impostor. If you want to be sure, compare it with the output of `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server. RickSSH remembers the answer; if the key ever changes, you get a red warning.

![Trust this server?](screenshots/hostkey.png)

**Already have `~/.ssh/config`?** Sidebar › import button › *Import hosts from ~/.ssh/config*: every host becomes a session (with user, port, key, SSH bridge and tunnels).

## 3. Organize sessions: tabs and folders

![Session tabs and folders](screenshots/tabs-all.png)

**Session tabs** (top of the sidebar: *All, Work, Home, Local, VPN*, plus your own with **+**) separate environments. A tab shows its own sessions **and only its own open terminals**; switching tabs never disconnects anything. *All* shows everything, with a small badge naming each session's tab. Right-click a tab to rename, move, delete it, or *Open all side by side*. **Ctrl+Shift+PageDown / PageUp** cycles through tabs.

**Folders** work like File Explorer:
- **New folder** (folder icon at the top, or right-click a folder › *New subfolder*).
- **Drag** a session onto a folder to move it; drag a folder onto another folder to nest it; drop on empty space to move to the top level.
- **Select several:** Ctrl+click to add, Shift+click for a range, Ctrl+A for all, then drag them together.
- **Drag onto a session tab** (e.g. *VPN*) to move items to that tab.

**Classify sessions into tabs from *All*:** select the sessions (Ctrl+click, Shift+click or Ctrl+A). A bar appears at the bottom of the list: **Move to tab** lists your tabs (*Move to "Work"*, *Move to "Home"*…), *Move to a new tab...* creates one and moves them there, and *Take out of its tab* leaves them only under *All*. The same entries are in the right-click menu of a session, a folder or a selection. Under *All* the sessions stay visible with their new tab's badge, so you can keep sorting; **Esc** clears the selection.

![Select sessions under All and move them to a tab](screenshots/classify-tabs.png)
- **F2** renames, **Delete** deletes (with confirmation), **Enter** connects.
- **Search** filters by name, host or user.
- **Order:** the sort button at the top of the list (↓ icon) chooses **A–Z** or **My own order**. In your own order, drag a session or folder onto the top or bottom edge of another to place it before or after; drop on the middle of a folder to put it inside. *Reset my order to A–Z* starts over.

![Sort A–Z or your own order](screenshots/sort-menu.png)

## 4. Connect

- **Double-click** a session (or select it and press **Enter**).
- **Quick open:** **Ctrl+Shift+P**, type a few letters, **Enter**. **Shift+Enter** opens it on a separate connection.
- **Quick connect:** the ⚡ button above the session list (or **Ctrl+Shift+P**), type `user@host`, `user@host:2222` or paste an `ssh -p 2222 user@host` command, **Enter**. It connects without saving a session (no password is stored for it); right-click its title bar › **Save as session…** to keep it.

![Quick connect: type user@host](screenshots/quick-connect.png)

- **Drag a session onto the terminal area** to open it exactly there.
- Right-click a folder › **Open all side by side** to open a whole environment at once.

The status bar shows the connection: user, host and port; the resolved IP (when you connected by name); **KEX**, the key exchange that created this connection's keys, marked **PQ** when it is post-quantum; **Cipher**, the encryption protecting the traffic. Hover KEX to also see the server software and the type of host key the server proved its identity with. On the right, **CPU · RAM · Disk** show how busy the server is (Linux servers; yellow from 75 %, red from 90 %; hover for cores, load and sizes). They are read every 5 s over the same connection, without installing anything.

In the output, **ERROR** (also *fatal, critical, failed, panic*) is shown in red and **WARN** in yellow. Full-screen programs such as vim or less are left alone; *Settings › Appearance* turns it off.

If a connection drops, the terminal reconnects by itself and keeps its scrollback. It keeps trying (1, 2, 5, 10, 30 s) and tries again at once when the PC wakes up, the window gets focus, or the network comes back. After you type `exit`, press **Enter** to reconnect.

**Keep running when the connection drops:** session editor › *Advanced* › *Keep running when the connection drops*. The shell then runs in `tmux` on the server (it must be installed there), so a long job or Claude Code goes on while you are disconnected, and you get it back when the terminal reconnects or you open the session again, even another day. A second terminal of the same session has its own shell. Closing the tab leaves it running; type `exit`, or right-click › *End it on the server…*, to stop it. A restart of the server ends it. RickSSH uses its own tmux, without a status bar or prefix key and apart from your tmux sessions and settings. In these sessions the mouse does not reach programs such as vim, and the prompt is not coloured. bash and zsh only.

**Typing on slow connections:** when the server takes long to answer, the letters you type show at once instead of after the round trip. The first letter of each line still waits for the server, which is how passwords stay hidden. It does not work in full-screen programs or in programs that draw their own cursor. *Settings › Terminal › Show letters before the server answers*.

**When a terminal needs you** (it rings the bell or sends a notification), its tab shows a bell. If RickSSH is in the background you also get a desktop notification, as you do when a command of 10 s or more finishes (not in sessions kept running with tmux). In Claude Code, choose the terminal bell under `/config` › *Notifications*. *Settings › Behavior* turns it off.

**A shell of your own PC** (Windows): the same opener lists PowerShell, Command Prompt and your WSL distributions under *This computer*. They work like any other terminal; the files panel, tunnels and VS Code button are only for servers.

## 5. Many terminals: side by side, like windows

![Terminals side by side, grouped by server](screenshots/split.png)

Terminals behave like windows on a desktop with Snap. **Each terminal you open places itself:** side by side with the
others, **grouped by server IP** (each server has its own colour), sized to fit the screen. Nothing to press.

From there, you decide:

| To | Do |
|---|---|
| Move a terminal | Drag its **title bar** or its **tab** onto another terminal. Before you let go, an outline shows where it lands: **an edge** gives that half, **a corner** that quarter, **the middle** takes that terminal's place (the one replaced stays open as a tab). |
| Fill the space a corner left | The empty space offers the other open terminals (*Put a terminal here*) or *Open a saved session…*; its × gives the space back. |
| Resize | Drag the gap between two terminals; double-click it to even them out. |
| See one at a time | Double-click a title bar, **Ctrl+Shift+Enter**, **Ctrl+Shift+D**, or the side-by-side button at the top right (lit while side by side): the terminal is maximized, the tabs switch between terminals. Again to go back to side by side. |
| Another terminal on the same server | **Double-click its tab** (or **Ctrl+Shift+T**): it opens at once, beside it. Rename a tab with **F2** or right-click. |
| More room | **Ctrl+B** hides Sessions and Files; the terminals take the whole width. **Ctrl+B** again brings them back (as in VS Code). |
| Put one away | Right-click its title bar › **Minimize**. It stays open as a tab (in italics); click the tab to bring it back to the same place. |
| Go back to the automatic arrangement | **Arrange by server** (grid button at the top right, shown once you have moved something) or **Ctrl+Shift+L**. |

**Terminals you can't see tell you when something happens:** a dot on the tab means new output; a ✓ means a command
that ran 5 seconds or more has finished (with a short notice). Both go away when you look at it.

Once you move or resize something, that session tab keeps **your** layout: new terminals open beside a terminal on the
same server (or beside the one you opened them from), never squeezing a terminal smaller than about 45 columns.

**Adding screens is instant:**

| To | Do |
|---|---|
| Open another terminal on the same server | Right-click the title bar › **Duplicate**, or **Ctrl+Shift+T**. It shares the existing connection, so it opens immediately. |
| Open a different session next to a terminal | Right-click the title bar › **Open another session here…** (quick open) |
| Open a session exactly where you want it | Drag it from the session list onto a terminal: the same outline shows where it lands. |

A title bar shows only the server and the folder, plus × to close. Everything else is on its right-click menu
(duplicate, open another session, files, tunnels, VS Code, rename, maximize, minimize, reconnect). Drag **tabs** in the
tab bar to reorder them; **Ctrl+Tab** / **Alt+Shift+→** move between tabs / terminals.

## 6. The left column: Sessions and Files

**Like MobaXterm:** once you are connected, the left column shows that server's files instead of the session list, so
the terminal keeps the whole right side. Two tabs at the top of the column:

| Tab | What it shows |
|---|---|
| **Sessions** | Your saved sessions, grouped under headings: each folder (with its path, e.g. WORK · PRODUCTION) and, in **All**, the sessions outside folders by tab (HOME, WORK…). Each row shows the name, `user@host`, and **connect** (or **open** when it's running): one click. Double-click also connects; right-click for everything else. |
| **Files** (when a session is open) | The files of the selected terminal's server, **following your `cd`** (untick *Follow* to browse freely). The coloured dot at the start of the path is that server's colour; click another terminal to see its files. Each terminal remembers its own folder. |

**Uploads and downloads** show at the bottom of Files while they run (with cancel); a failed one stays until you dismiss it. The Files tab counts running transfers, and so does the status bar (click it to see them).

**Ctrl+Shift+B** switches between Sessions and Files; **Ctrl+B** hides the column (and shows it again). Drag the column's right edge to resize it (double-click to reset).

![One session: its files on the left, following the terminal](screenshots/files.png)

**Working with files:**

| To | Do |
|---|---|
| Go somewhere | Double-click folders, click a folder name in the path bar, use ↑ (parent) and ⌂ (home), or click empty space in the path bar and type a path |
| Upload | **Drag files or folders** from Explorer/Finder onto the terminal (→ the folder you are in) or onto the file list (→ the folder shown, or onto a folder row). It starts at once, while big folders are still being read; on Linux/macOS servers a folder goes as one stream (tar), so thousands of small files take a moment, not minutes. The × next to the progress (bottom of Files, or in the status bar) cancels it: what's done stays, the half-sent file is removed. Photos dragged from a browser, WhatsApp, Outlook or the Photos app work too. When a **picture** dropped on the terminal has uploaded, its full path is pasted at the cursor (without Enter), so a program such as Claude Code picks it up. Dropped *text* is typed into the terminal instead. Or the upload button. |
| Upload what you copied | Copy files (or take a screenshot) on your computer, click the terminal, **Ctrl+V**. A picture's path is pasted at the cursor once it has uploaded, as with a drop. |
| Edit | **Double-click a file**: it opens in VS Code on your PC (all your extensions), and every save (Ctrl+S) is written back to the server, keeping its permissions. Works on routers without SFTP too; nothing is installed on the server. A save that fails says so, and saving again retries. |
| Download | Right-click › *Download to Downloads* / *Download to…* (works on several selected files) |
| Move to another folder | **Drag** files or folders onto a folder in the list, or onto a folder name in the path bar (that's how they go up). Hold **Ctrl** while dropping to copy instead. |
| Copy / move between folders | Select, **Ctrl+C** (copy) or **Ctrl+X** (cut; the rows dim), go to another folder, **Ctrl+V**. Or right-click › *Copy* / *Cut* / *Paste*; right-click a folder › *Paste into this folder*. The server does it itself, so it's instant. Pasting where the name exists makes "name (copy)". Pasting on another server's files copies them through this PC, with progress like an upload. |
| Download to the clipboard | Right-click › *Copy to your computer*, then paste in Explorer/Finder. |
| Manage | Right-click: rename (F2), delete (Del), new folder, **Copy full path** (file name included; one per line for several), **Copy name**, *cd here in the terminal* |

**Servers without SFTP** (routers such as Juniper's Junos, locked-down devices): nothing to set up. When a server
refuses SFTP, RickSSH runs the file operations as ordinary commands (`stat`, `mkdir`, `mv`, `rm`, `tar`) on a separate
channel of the same connection, never in your terminal, so everything above works the same. The device needs a
Unix shell for your user (on Junos, log in as root).

**Hidden files** (`.cache`, `.config`...) are hidden, like in a file manager. The eye button in the toolbar, or **Ctrl+H** in the list, shows them.


## 7. Copy and paste

- **Ctrl+C** copies when text is selected (otherwise it sends Ctrl+C to the program, as usual). **Ctrl+V** pastes. **Ctrl+Shift+C / V** always copy / paste.
- Pasting multi-line text uses *bracketed paste*, so the shell does not run lines by surprise. Where the shell or program does not support it, RickSSH shows the lines and asks first (*Settings › Terminal*).
- Right-click menu: copy, paste, select all, find, clear. In Settings you can make right-click paste directly (PuTTY style) or enable copy-on-select.
- Remote programs (tmux, vim with OSC 52) can put text on your clipboard.
- **Find** in the scrollback: **Ctrl+Shift+F** (Enter next, Shift+Enter previous, case and regex options).

## 8. Run a command on many servers

![Multi-execution](screenshots/multiexec.png)

**Ctrl+Shift+M** (or the broadcast button) opens multi-execution. Tick terminals in the tab bar, click a server chip, or click *N of M selected* to select all (again: none); type a command and press **Enter** to run it on all of them. **Broadcast typing** mirrors everything you type in a selected terminal to the others (useful for editing the same file on several servers). Ctrl+C in the empty command box sends Ctrl+C to all.

**Saved commands** (**Ctrl+Shift+S**, or the `>_` button): keep the commands you use often. Type a few letters and press **Enter** to send one to the terminal you are in, or to all the selected ones while multi-execution is open. A command is typed and waits for your Enter, or runs at once if you ticked that (⚡). They are stored as plain text, so don't put passwords in them.

## 9. Open the folder in VS Code

The **</>** button at the top right (or **Ctrl+Shift+E**) opens VS Code with **Remote - SSH** on that server, ready to edit, run and commit: in the folder selected in the Files view, otherwise in the folder you are in.

Other ways: right-click a folder in the Files view, or a terminal's title bar › *Open in Visual Studio Code*.

Needs: VS Code with the *Remote - SSH* extension. VS Code makes its own SSH connection: keys in `~/.ssh` (or your ssh-agent) work without prompts; otherwise VS Code asks for the password. Sessions that use an SSH bridge need that bridge in your `~/.ssh/config` (`ProxyJump`) for VS Code. If VS Code is installed in an unusual place, set its path in Settings.

## 10. Tunnels, X11 and SSH bridges

**Tunnels** (session editor › *Tunnels*, or live: right-click a terminal › *Tunnels…* / **Ctrl+Shift+U**):

| Type | Example | Use |
|---|---|---|
| Local (-L) | `127.0.0.1:5432 → localhost:5432` | Reach the server's database from your PC |
| Remote (-R) | `server:8080 → localhost:3000` | Let the server reach a dev server on your PC |
| Dynamic (-D) | SOCKS `127.0.0.1:1080` | Browse through the server |

Saved tunnels marked *auto* start when the session connects.

**X11:** session editor › *X11* › enable. Needs an X server on your computer listening on TCP (for example VcXsrv or X410 on Windows, XQuartz on macOS). Then run graphical programs (`xclock`) in the terminal.

**SSH Bridge** (also called jump host): for a device you can only reach from another machine, such as a router behind a Raspberry Pi. In the device's session editor › *SSH Bridge* › **+ Add bridge**, once per machine on the way, in order from your PC outwards. Each bridge is either a saved session, or typed in place: host, port, user and password (stored encrypted like the session's own; leave the password empty to be asked). The line at the top shows the route, e.g. `This PC → Pi → switch → root@router`; ↑ moves a bridge earlier, × removes it. Opening the device logs in to each bridge in turn, the next one from the one before, then to the device: one double-click, up to five bridges. Tabs, files and drag and drop work as usual.

## 11. Keys: generate, import, install

Session editor › *Authentication* › *Key*:
1. **Generate new key** creates a key pair and stores the private key in the vault. Its public key is shown.
2. Save, connect once with the password, then **Install on server**: RickSSH adds the public key to `~/.ssh/authorized_keys`.
3. Switch the method to *Private / public key* (or leave *Automatic*). From now on, no password is needed.

You can also point to an existing key file (it is only read, never changed) or import a key file into the vault. Copy the public key with **Copy public key**.

### SSH agent and hardware security keys

In the session editor › *Authentication*, choose **SSH agent or hardware security key**. RickSSH lists the keys your agent holds; pick one, because every key a server refuses counts as a failed login. The private key never reaches RickSSH.

- **Windows:** start the service *OpenSSH Authentication Agent* and add a key with `ssh-add`; or use Pageant 0.77+ or 1Password's SSH agent.
- **Linux, macOS:** the agent in `SSH_AUTH_SOCK`. If RickSSH was started from a menu, that variable may be missing.
- **Security keys (YubiKey...):** create one with `ssh-keygen -t ed25519-sk`, add it with `ssh-add`, and touch it when RickSSH says so. The files panel opens its own connection, so it asks for a second touch.

## 12. Settings and appearance

Sidebar › **Settings** (**Ctrl+,**). The window has five tabs:

| Tab | What you set |
|---|---|
| **Appearance** | The **app theme** (colours of the whole window), terminal colours, font (picked from the monospace fonts installed on your computer, or your own), size (**Ctrl+=** / **Ctrl+-** / **Ctrl+0** to zoom) and line spacing (*Compact · Normal · Comfortable · Spacious*) |
| **Terminal** | Cursor, scrollback, GPU or compatibility renderer, copy and paste behaviour, right click |
| **Behavior** | Reopen sessions at start, show files automatically, session list order, VS Code path |
| **Shortcuts** | Every keyboard shortcut (click a field, press the new keys) |
| **Sessions** | Export, import, import from MobaXterm or `~/.ssh/config` |

![Settings › Appearance: app themes](screenshots/settings-themes.png)

**App themes.** Six are built in: **Midnight** (default), **Ocean**, **Forest**, **Sunset**, **Graphite** and **Daylight** (light). Click one and the whole window changes at once, so you can try them; **Save** keeps it, **Cancel** goes back.

**Terminal themes** are separate, so you can combine any window theme with any terminal look. Each terminal theme is three colours: **background**, **text**, and **user & prompt** (the colour servers print `user@host` in; it is also the cursor colour). The default, **Classic**, is white text on black with a green prompt. Also built in: Midnight, Ocean, Amber, Violet, Solarized, Gruvbox and Paper (light), plus **Match app theme**, which uses the window theme's colours. Each card shows a real prompt in its colours; click to try.

![Settings › Appearance: terminal themes](screenshots/settings-terminal-themes.png)

**Servers whose prompt has no colours** (macOS, `root` on Ubuntu, many others) print `user@host` in the same colour as the output. RickSSH then colours the prompt itself, in that terminal only and without changing anything on the server: `user@host` in the theme's prompt colour and the folder in blue. Prompts that already have colours are left as they are. Works with bash and zsh; turn it off in Settings › Terminal (*Colour the prompt…*).

**Your own terminal theme:** **New terminal theme**, give it a name and pick the three colours; your open terminals change as you go, and a tip appears if the text or prompt would be hard to read.

**Your own app theme.** Click **New theme** (it starts from the theme you have selected), name it and adjust its eight colours: background, panels, buttons & inputs, hover & selected, borders, text, secondary text and accent. The window behind updates as you go. **Save theme** adds it next to the built-in ones; your themes have edit and delete buttons.

![The Daylight theme](screenshots/theme-daylight.png)

Per session (editor › *Advanced*): terminal type, keep-alive, timeout, folder tracking, a command to run after login, environment variables, automatic reconnect, legacy algorithms for old devices.

**Your IP addresses** are always at the top right (LAN, Wi-Fi, VPN). Click to see all and copy one; *Show public IP* asks an online service once.

## 13. Import, export, backup

- **Export sessions** (sidebar import button, or Settings): one file encrypted with a passphrase you choose, optionally including saved passwords and keys. Use it to move to another computer or as a backup.
- **Import** that file on the other computer with the same passphrase. Existing sessions are never overwritten.
- **Import ~/.ssh/config** at any time.

### Sync between your computers

**Settings › Sessions › Sync between computers:** choose a folder your computers share (OneDrive, Dropbox, Syncthing, a network drive) and a passphrase of 12 characters or more. Do the same, with the same passphrase, on each computer. Changes travel a few seconds after you make them, as fast as the folder does.

- Sessions, folders and tabs are synced; settings, themes and trusted host keys are not. Passwords and keys only if you tick the box.
- If the same session was edited on two computers before they synced, the one that syncs last wins. Different sessions are joined.
- A key *file* path is synced as text: the file has to be in the same place on the other computer. A key in the RickSSH vault travels with passwords and keys.
- If you forget the passphrase nobody can recover it: turn sync off everywhere, delete `rickssh-sync.rickssh` and turn it on again.

## 14. Keyboard shortcuts

| Action | Default |
|---|---|
| Quick open a session | Ctrl+Shift+P |
| New session | Ctrl+Shift+N |
| Search sessions | Ctrl+Shift+K |
| Next / previous session tab | Ctrl+Shift+PageDown / PageUp |
| Copy / paste | Ctrl+Shift+C / Ctrl+Shift+V (and smart Ctrl+C / Ctrl+V) |
| Find in terminal | Ctrl+Shift+F |
| Side by side / one at a time | Ctrl+Shift+D |
| Arrange terminals by server | Ctrl+Shift+L |
| Maximize / side by side | Ctrl+Shift+Enter |
| Next / previous tab | Ctrl+Tab / Ctrl+Shift+Tab |
| Next / previous pane | Alt+Shift+→ / Alt+Shift+← |
| Duplicate terminal | Ctrl+Shift+T |
| Close terminal | Ctrl+Shift+W |
| Rename tab | F2 |
| Hide / show the left column | Ctrl+B |
| Files ⇄ Sessions | Ctrl+Shift+B |
| Multi-execution | Ctrl+Shift+M |
| Saved commands | Ctrl+Shift+S |
| Tunnels | Ctrl+Shift+U |
| Open folder in VS Code | Ctrl+Shift+E |
| Font bigger / smaller / reset | Ctrl+= / Ctrl+- / Ctrl+0 |
| Settings | Ctrl+, |

All of them can be changed in Settings.

## 15. Troubleshooting

| Symptom | What to do |
|---|---|
| "Authentication failed" | Check user and password/key in the editor. For keys, the server needs the public key in `~/.ssh/authorized_keys` (use *Install on server*). |
| "This server accepts only SSH keys" | The server has password login turned off. Choose your private key in the session editor › *Authentication* (or log in once some other way and use *Install on server*). |
| "Host key changed" warning | The server was reinstalled, or someone is intercepting. Verify the fingerprint on the server; if expected, accept; to start over, right-click the session › *Forget host key*. |
| Old router/switch will not connect | Session editor › *Advanced* › *Allow legacy algorithms*. |
| Dropped files went to the home folder | Folder tracking works with bash and zsh on Linux/Unix servers. With other shells, files go to the folder shown in the file browser. |
| `user@host` looks the same as the output | The server's prompt has no colours and RickSSH could not colour it: the shell is not bash or zsh, folder tracking is off for that session (editor › *Advanced*), or *Colour the prompt* is off in Settings › Terminal. Open a new terminal after changing it. |
| Status bar does not say "PQ secure" | The server's OpenSSH is older than 8.5 (or not OpenSSH). The connection is still encrypted with classic key exchange. |
| VS Code does not open | Install VS Code and the *Remote - SSH* extension, or set its path in Settings. |
| Linux: blank window | Install WebKitGTK: `sudo apt install libwebkit2gtk-4.1-0`. |
| Linux: paste of files does nothing | Install `wl-clipboard` (Wayland) or `xclip` (X11). |

## Importing from MobaXterm

Open the **⋯** menu above the session list, or **Settings**, and choose **Import sessions from MobaXterm**. RickSSH
reads MobaXterm's saved sessions from `%APPDATA%\MobaXterm\MobaXterm.ini`, or `Documents\MobaXterm`, whichever is
newer, without changing anything there.

- **Kept:** each SSH session's name, host, port, username, private key and startup command, in the **same folders as
  in MobaXterm**. Importing again only adds sessions that aren't already there.
- **Not imported:**
  - **Passwords**, which MobaXterm protects with its master password. RickSSH asks for each one the first time and
    offers to save it.
  - **Non-SSH sessions**, such as VNC or RDP.
  - **MobaXterm's X11 setting**, because RickSSH has no built-in X server.
- **Missing keys and usernames:** if a key file has moved, or MobaXterm had no username, the session's notes say so.

## Should I save passwords?

RickSSH asks for a password only when you open a session, and doesn't save it unless you tick **Save it**. If you do, RickSSH stores it
encrypted with Windows' own protection (DPAPI) for your Windows account. It's never stored in `sessions.json`.

| Choice | Good for | Trade-off |
|---|---|---|
| **Key pair (best)** | Servers you use often | Most secure and no typing. Use an Ed25519 key with a passphrase, and save the passphrase |
| **Saved password** | A personal PC that only you use | Anyone using your unlocked Windows account can connect |
| **Type it each time** | Shared PCs, and very sensitive servers | Safest for a password, but less convenient |

Avoid using the same password on several servers. Turn off password login on a server once a key works.
