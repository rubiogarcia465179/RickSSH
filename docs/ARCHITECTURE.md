# Architecture: how RickSSH works

This document walks through RickSSH from the outside in. Every section has a schematic first and the explanation after it, so you can follow (and explain) what happens at each step.

- [Explain RickSSH in 5 minutes](#explain-rickssh-in-5-minutes)
- [1. The building blocks](#1-the-building-blocks)
- [2. Projects and what lives where](#2-projects-and-what-lives-where)
- [3. Startup](#3-startup)
- [4. Opening a session](#4-opening-a-session)
- [5. The path of a keystroke](#5-the-path-of-a-keystroke)
- [6. The path of output, and flow control](#6-the-path-of-output-and-flow-control)
- [7. Many terminals: tabs, connections and channels](#7-many-terminals-tabs-connections-and-channels)
- [8. Split view and drag-and-drop arrangement](#8-split-view-and-drag-and-drop-arrangement)
- [9. Files: browser, drag-and-drop, clipboard](#9-files-browser-drag-and-drop-clipboard)
- [10. Folder tracking (shell integration)](#10-folder-tracking-shell-integration)
- [11. Sessions, folders and tabs (the data model)](#11-sessions-folders-and-tabs-the-data-model)
- [12. Secrets and trust](#12-secrets-and-trust)
- [13. Tunnels, X11, jump hosts, VS Code](#13-tunnels-x11-jump-hosts-vs-code)
- [14. One codebase, three operating systems](#14-one-codebase-three-operating-systems)
- [15. The message protocol between UI and engine](#15-the-message-protocol-between-ui-and-engine)

---

## Explain RickSSH in 5 minutes

1. **It is two programs in one window.** A *UI* (a local web page: TypeScript + xterm.js, the same terminal component VS Code uses) and an *engine* (.NET: SSH.NET does the SSH protocol). They talk through a tiny message channel.
2. **The engine owns every connection.** One SSH connection per server; each terminal tab is a *channel* inside it, which is why a second tab opens in ~3 ms.
3. **The hot paths are short and never wait on each other.** Keystrokes go straight to a per-terminal queue; output comes from a per-terminal reader thread, is batched while busy and sent at once when idle. Flow control stops a flooding terminal from freezing the UI, and *input priority* lets your echo jump the queue.
4. **Split view is computed, not hand-made.** Panes are grouped by the server's IP and placed by a small layout function. Moving or adding a pane only re-parents existing terminals, so nothing reconnects or loses scrollback.
5. **Files go where you are.** The engine learns your shell's current folder (OSC 7), so dropping or pasting files uploads them right there, over an SFTP connection that was opened in the background before you needed it.
6. **Security is the default.** Post-quantum hybrid key exchange first, pinned host keys, secrets encrypted by the OS keystore, legacy algorithms off.
7. **It runs on Windows, Linux and macOS** because the engine and UI are portable; only a thin *host* (a Win32 window with WebView2 on Windows, Photino on Linux/macOS) is per-platform.

## 1. The building blocks

```mermaid
flowchart TB
    subgraph Window["RickSSH window"]
        direction TB
        subgraph UI["UI — web/ (TypeScript, runs in the web view)"]
            SB["Session manager<br/>tabs · folders · search"]
            WS["Workspace<br/>tabs · split view · drag & drop"]
            XT["xterm.js terminals<br/>(WebGL)"]
            FP["File browser"]
            ME["Multi-exec bar"]
        end
        BR["Bridge — RickSSH.Host<br/>messages ⇄ calls"]
        subgraph Core["Engine — RickSSH.Core (.NET)"]
            SM["SessionManager<br/>connections + terminals"]
            TS["TerminalSession<br/>reader thread · writer · flow control"]
            CN["SshConnector<br/>auth · host keys · algorithms · jump hosts"]
            TM["TransferManager<br/>tar stream + SFTP up, SFTP down"]
            TU["TunnelManager<br/>-L -R -D, X11"]
            ST["ProfileStore · CredentialVault · KnownHostsStore"]
        end
    end
    HOST["Native host<br/>Win32+WebView2 (Windows) · Photino (Linux/macOS)<br/>clipboard · dialogs · window"]
    LIB["SSH.NET<br/>SSH-2 protocol, SFTP, forwarding"]
    UI <--> BR
    BR <--> Core
    BR <--> HOST
    Core --> LIB
    LIB <== "TCP / SSH" ==> SERVERS[("SSH servers")]
```

| Block | Responsibility | Key files |
|---|---|---|
| UI | Everything you see and click; terminal rendering | `web/src/app.ts`, `terminals.ts`, `ui/*.ts`, `layout.ts` |
| Bridge | Turns UI messages into engine calls and engine events into UI messages; the only connection between the two | `src/RickSSH.Host/BridgeCore.cs`, `OutputHub.cs` |
| Engine | SSH sessions, terminals, files, tunnels, storage | `src/RickSSH.Core/**` |
| Host | The window, the web view, clipboard and file dialogs of each OS | `src/RickSSH.App` (Windows), `src/RickSSH.Desktop` (Linux/macOS) |
| SSH.NET | The SSH protocol itself (not modified) | NuGet package |

## 2. Projects and what lives where

```mermaid
flowchart LR
    web["web/<br/>TypeScript UI<br/>→ built into wwwroot"] -.bundled into.-> App & Desktop
    Core["RickSSH.Core<br/>net10.0, cross-platform"] --> Host["RickSSH.Host<br/>net10.0, cross-platform"]
    Host --> App["RickSSH.App<br/>Win32 window + WebView2<br/>Windows x64 / ARM64"]
    Host --> Desktop["RickSSH.Desktop<br/>Photino<br/>Linux, macOS"]
    Core --> Bench["tools/RickSSH.Bench"]
    Core --> T1["tests/RickSSH.Core.Tests"]
    Host --> T2["tests/RickSSH.Host.Tests"]
```

Data on disk (all in RickSSH's own folders; nothing else on the computer is touched):

| File | Location (Windows / Linux / macOS) | Content |
|---|---|---|
| `sessions.json` | `%APPDATA%\RickSSH` / `~/.config/RickSSH` / `~/Library/Application Support/RickSSH`* | Tabs, folders, sessions. No secrets. |
| `settings.json` | same | Appearance, shortcuts, last open sessions |
| `known_hosts.json` | same | Pinned host key fingerprints |
| `vault.bin` | `%LOCALAPPDATA%\RickSSH` / `~/.local/share/RickSSH` | Encrypted secrets |
| `WebView2/` | `%LOCALAPPDATA%\RickSSH` | Web view cache (Windows) |

\* .NET's `ApplicationData` folder per OS. With a `portable.flag` file next to the executable, everything goes into `./data` instead.

## 3. Startup

```mermaid
sequenceDiagram
    autonumber
    participant OS
    participant Host as Host (Win32 / Photino)
    participant Store as Stores (background thread)
    participant WV as Web view
    participant UI
    participant Br as Bridge
    OS->>Host: start RickSSH (native ARM64/x64, ReadyToRun)
    par in parallel
        Host->>Store: load sessions, vault, known hosts
    and
        Host->>WV: create web view, map local folder → private origin
    end
    Host->>Br: create bridge (stores + platform)
    Host->>WV: navigate to index.html (local, ~600 KB JS)
    WV->>UI: boot
    UI->>Br: rpc app.init
    Br-->>UI: sessions, settings, version, OS
    UI->>UI: render sidebar, tabs, workspace
    UI->>Br: rpc net.addresses (your IPs, top right)
    opt "Reopen last sessions"
        UI->>Br: term.open × N (connect in parallel)
    end
```

Loading the stores and starting the web view happen at the same time, because both take tens of milliseconds. Everything is local: no network request is made at startup.

## 4. Opening a session

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant UI
    participant Br as Bridge
    participant SM as SessionManager
    participant C as SshConnector
    participant S as Server
    You->>UI: double-click "web-01"
    UI->>UI: create pane at once ("Connecting…")
    UI->>Br: rpc term.open {profileId, cols, rows}
    Br->>SM: OpenTerminalAsync (off the UI thread)
    alt already connected to this server
        SM->>S: open new channel (≈1 round trip)
    else new connection
        SM->>C: ConnectAsync(profile)
        C->>C: resolve host once → IP (the split-view group)
        C->>C: secrets from vault, auth methods, algorithm policy (PQ first)
        C->>S: TCP + SSH handshake
        S-->>C: host key
        alt key pinned
            C->>S: continue
        else unknown / changed
            C-->>UI: ask "Trust this server?" (outside the handshake)
            You->>UI: Trust
            C->>S: reconnect with the pinned key
        end
        C->>S: authenticate (key / password / interactive)
        SM->>SM: start saved tunnels, X11, pre-warm SFTP (background)
        SM->>S: open shell channel (pty, xterm-256color)
    end
    SM-->>Br: TerminalInfo (id, IP, cipher, key exchange, PQ?)
    Br-->>UI: result
    UI->>UI: place pane in its IP group, show "PQ secure", open file browser
```

## 5. The path of a keystroke

```mermaid
flowchart LR
    K["You press a key"] --> X["xterm.js onData"]
    X -->|"input priority:<br/>mark this pane as typing"| P["bridge.sendInput<br/>'\u0001i' + id + '\u0001' + data<br/>(plain string, no JSON)"]
    P --> H["Host: message event<br/>(UI thread)"]
    H --> B["BridgeCore.HandleFast"]
    B --> Q["TerminalSession input queue<br/>(lock-free channel, never blocks)"]
    Q --> W["writer task: drain burst,<br/>ShellStream.Write + Flush"]
    W --> N(("SSH channel<br/>→ server"))
```

- Measured: **0.5 ms** median from keystroke to the echo parsed on screen (full path, local server).
- The UI thread never touches the network: it only enqueues.
- A burst of keys (paste, fast typing) is written and flushed as one packet.

## 6. The path of output, and flow control

```mermaid
flowchart LR
    S(("server")) --> R["Reader thread (1 per terminal)<br/>blocking Read, then drain what is<br/>already buffered (≤128 KB)"]
    R --> D["UTF-8 decoder (stateful)<br/>+ OSC 7 folder tracking"]
    D --> O["OutputHub<br/>per-terminal pending text"]
    O -->|"one UI turn at a time<br/>small frames first, ≤256 K each"| F["frame '\u0001o' + id + '\u0001' + text"]
    F --> J["UI: per-terminal queue"]
    J -->|"chunks of 256 K<br/>(32 K for background panes right after you type)"| XT["xterm.js parse + WebGL render"]
    XT -->|"ack chars rendered<br/>(batched per 128 K)"| A["TerminalSession.Ack"]
    A -->|"> 1 M chars unacked → pause reading<br/>< 256 K → resume"| R
```

Why each piece exists:

| Piece | Problem it solves |
|---|---|
| Drain what is already buffered | An idle keystroke echo goes out immediately (no timer), while a burst becomes one big message instead of thousands. |
| OutputHub, one pending UI turn | Many reader threads, one UI thread: at most one callback is queued; it posts everything pending. |
| Small frames first, bounded slices, input-priority scheduling | A flooding terminal never delays the UI thread's handling of your keystrokes. (Bug found in testing: typing lagged 135 ms during floods; fixed.) |
| Chunked feeding of xterm.js | xterm.js never holds a large backlog, so another pane's echo can be drawn next. |
| Input priority (gate) | For 50 ms after you type in a pane, other panes wait, so your echo is parsed first. Result: 0.5 ms median while 3 panes print 40 MB each. |
| Acks and watermarks | If the screen cannot keep up (e.g. `cat` of a huge file), the engine stops reading; SSH flow control then slows the server. Ctrl+C still works because input is independent. |

## 7. Many terminals: tabs, connections and channels

```mermaid
flowchart TB
    subgraph UI["UI: 5 tabs / panes"]
        T1["web-01 (1)"]
        T2["web-01 (2)"]
        T3["web-02"]
        T4["api-01"]
        T5["db-01"]
    end
    subgraph Engine["SessionManager pool (key = session id)"]
        C1["Connection web-01<br/>refs = 2"]
        C2["Connection web-02<br/>refs = 1"]
        C3["Connection api-01"]
        C4["Connection db-01"]
        SF1["SFTP (pre-warmed)"]
    end
    T1 -- "channel 0" --> C1
    T2 -- "channel 1" --> C1
    C1 -.-> SF1
    T3 --> C2
    T4 --> C3
    T5 --> C4
```

- Tabs of the same session share one SSH connection (one TCP + handshake), each with its own channel. **Duplicate** opens in ~3 ms (engine) / ~60 ms (until the new shell prompt is on screen).
- If the server refuses another channel (OpenSSH `MaxSessions`, default 10), RickSSH transparently opens a separate connection.
- The connection closes when its last tab closes.
- If the connection drops, every tab on it shows "Connection lost" and reconnects automatically (1 s, 2 s, 5 s, … up to 5 tries), in the same pane with its scrollback. Typing `exit` does **not** trigger a reconnect; press Enter to reconnect manually.

## 8. Split view and drag-and-drop arrangement

```mermaid
flowchart LR
    V["Open terminals<br/>(in your order)"] --> G["Group by IP<br/>(resolved at connect)"]
    G --> O["Order groups:<br/>dragged order, then by address<br/>(10.0.0.9 before 10.0.0.10)"]
    O --> OG["Outer grid of groups<br/>best cols × rows for the screen"]
    OG --> IG["Inner grid per group<br/>panes ≈ 1.9:1 (≈ 80×24 shape)"]
    IG --> R["Re-parent existing pane elements<br/>into the new slots"]
```

`layout.ts → autoLayout()` is a pure function: given the panes, the screen size and options, it returns rows of groups and rows of panes. `bestGrid()` tries every column count and picks the one whose cells are closest to a comfortable terminal shape, never leaving an empty row. The workspace compares a *signature* of the result with the previous one and only touches the DOM when the arrangement changed. Existing terminal elements are **moved**, never recreated, so adding a pane while in split view never disconnects, flickers or loses scrollback. Hidden terminals (other session tabs, tabs mode) stay alive in an invisible layer of the same size, so their remote size stays correct.

Drag-and-drop:

```mermaid
flowchart TD
    A["Drag a pane title bar"] --> B{"Drop on a pane"}
    B -->|"same group, or Free layout"| C["Move before/after it<br/>(edge nearest the pointer)"]
    B -->|"other server's pane<br/>(grouped layout)"| D["Move the whole group"]
    E["Drag a group header"] --> D
    F["Drag a tab"] --> C
    G["Drag sessions from the sidebar"] --> H["Open them at the drop position"]
    I["Free layout (Ctrl+Shift+L)"] --> J["One grid, any order"]
```

Quick actions on every pane: duplicate, open another session next to it (quick open), VS Code, files, maximize, close. Server groups have a "+" (another terminal on that server).

## 9. Files: browser, drag-and-drop, clipboard

```mermaid
flowchart TB
    subgraph Sources
        D1["Drop files on a terminal"]
        D2["Drop files on the file browser<br/>(or on a folder in it)"]
        D3["Ctrl+V with files / a screenshot<br/>on the clipboard"]
        D4["Upload button (file dialog)"]
    end
    D1 & D3 --> T{"Target folder"}
    T -->|"1. shell's current folder (OSC 7)"| UP
    T -->|"2. folder shown in the file browser"| UP
    T -->|"3. home folder"| UP
    D2 & D4 --> UP["TransferManager.Upload<br/>small files + folders: one tar stream (exec channel)<br/>files over 8 MiB: SFTP, 8 in parallel<br/>no tar on the server: SFTP for all"]
    UP --> SFTP(("pre-warmed SFTP connection"))
    SFTP --> DONE["toast + file browser refresh"]
```

How the dropped files reach the engine depends on the platform, because a web page normally never sees file paths:

| Platform | Mechanism | Speed |
|---|---|---|
| Windows (WebView2) | `postMessageWithAdditionalObjects` hands the host the real paths | Native disk → SFTP |
| Linux (file managers) | The drop also carries `text/uri-list` (`file://` paths) | Native disk → SFTP |
| macOS / other | The UI streams the files' bytes in 1 MiB chunks to a temp folder (folders included), then uploads | Fast, one extra local copy |

The right panel (`web/src/ui/sftp.ts`) has three views: **Files**, **Sessions** and **Transfers**. Files is bound to the *active* terminal:

```mermaid
flowchart LR
    P1["click a pane"] --> A["App.setActive(view)"]
    C["click a chip<br/>(one per pane on screen)"] --> A
    S["click a session<br/>in the Sessions view"] --> F{"open?"}
    F -->|yes| A
    F -->|no| O["App.open → connect"] --> A
    A --> B["panel.bind(view)"]
    B --> D["folder = that view's remembered folder<br/>else its shell folder (OSC 7) else home"]
    D --> L["sftp.list over that server's SFTP connection"]
    L --> V["file list + 'Open in Visual Studio Code'<br/>(selected folder, else the folder shown)"]
```

Downloads: double-click a file (→ Downloads), right-click › *Download to…*, or **Copy to your computer** (downloads to a temp folder and puts the files on the system clipboard, ready to paste in Explorer/Finder/Files).

Servers that refuse SFTP (Junos routers) are handled by `RemoteFs`: the first refusal sets `SshConnection.NoSftp`, and from then on listing (`stat -c` in one exec), mkdir/mv/rm, downloads (`tar -c` unpacked by `TarReader`) and uploads (the tar stream, big files included) go over exec channels.

Between folders: dragging rows onto a folder (or a path-bar folder), or Ctrl+C / Ctrl+X then Ctrl+V, calls `sftp.paste`. On the same server (same IP and port) `RemoteFileOps` lets the server do the work: an SFTP rename for a move (`mv` when that fails, e.g. across disks) and `cp -Rp` on an exec channel for a copy, so nothing passes through this PC. A copy never overwrites (" (copy)" is added); a move skips names that already exist and says so. On another server it is a download to a temp folder followed by an upload, shown like any transfer.

## 10. Folder tracking (shell integration)

```mermaid
sequenceDiagram
    autonumber
    participant T as TerminalSession
    participant Sh as Remote shell (bash/zsh)
    participant UI
    Sh-->>T: banner + first prompt "admin@web-01:~$ "
    Note over T: output quiet 250 ms and last line has no newline → it's a prompt
    T->>Sh: " __rk_osc7(){…}; PROMPT_COMMAND=…; printf '\e]777;rickssh-ready\a'⏎"
    Note over T: hide everything until the ready marker (your keys wait meanwhile)
    Sh-->>T: (echo of that line)… ESC]777;rickssh-ready BEL
    T-->>UI: "\r\e[K" (erase old prompt line) + new prompt
    Sh-->>T: ESC]7;file://web-01/home/admin BEL  (on every prompt)
    T-->>UI: event cwd = /home/admin → status bar, pane title, file browser follows
```

Only in memory, only in that shell, only for Unix OpenSSH servers in *Auto* mode. If the marker never comes (unsupported shell), RickSSH stops hiding output after 2.5 s and drops back to the file browser's folder for uploads.

## 11. Sessions, folders and tabs (the data model)

```mermaid
erDiagram
    SPACE ||--o{ FOLDER : "top-level folders"
    SPACE ||--o{ SESSION : "contains"
    FOLDER ||--o{ FOLDER : "subfolders"
    FOLDER ||--o{ SESSION : "contains"
    SESSION ||--o{ TUNNEL : "saved tunnels"
    SESSION |o--o| SESSION : "jump host"
    SESSION ||--o{ SECRET : "vault: password, passphrase, private key"
    SPACE { string id string name }
    FOLDER { string id string name string parentId string spaceId bool expanded }
    SESSION { string id string name string host int port string username string folderId string spaceId string auth }
```

Rules that make it behave like File Explorer:
- A folder, its subfolders and all sessions in them always share one tab. Dropping a folder on another tab moves the whole subtree.
- Dropping a session on another tab takes it out of a folder that belongs to the old tab.
- Deleting a tab keeps its folders and sessions (they stay under **All**).
- Deleting a session deletes its secrets; duplicating copies them.

## 12. Secrets and trust

```mermaid
flowchart LR
    subgraph Save
        E["Session editor:<br/>password / key / passphrase"] --> V["CredentialVault.Set"]
        V --> P{"OS"}
        P -->|Windows| DP["DPAPI (CurrentUser + entropy)"]
        P -->|macOS| KC["AES-256-GCM, key in Keychain"]
        P -->|Linux| SS["AES-256-GCM, key in Secret Service"]
        DP & KC & SS --> F[("vault.bin<br/>one ciphertext per secret")]
    end
    subgraph Connect
        F --> G["decrypt only while connecting"] --> AU["auth methods → SSH.NET"]
    end
```

Details, algorithms and the threat model: [SECURITY-MODEL.md](SECURITY-MODEL.md).

## 13. Tunnels, X11, jump hosts, VS Code

```mermaid
flowchart LR
    subgraph PC["Your computer"]
        L1["127.0.0.1:8080"]
        S1["SOCKS 127.0.0.1:1080"]
        X["X server :0 (TCP 6000)"]
        VS["VS Code"]
    end
    subgraph GW["Gateway (jump host)"]
        DT["direct-tcpip channel"]
    end
    subgraph SRV["Server"]
        A["localhost:80"]
        R["127.0.0.1:6010 (DISPLAY=localhost:10)"]
    end
    L1 -- "-L local forward" --> A
    S1 -- "-D dynamic: any host the server can reach" --> SRV
    R -- "-R remote forward (X11)" --> X
    PC -- "SSH to target, tunneled inside SSH to gateway" --> DT --> SRV
    VS -- "own Remote-SSH connection, same folder" --> SRV
```

- **Tunnels** are SSH.NET `ForwardedPortLocal/Remote/Dynamic`; saved ones start on connect, live ones from the terminal's right-click menu.
- **X11**: SSH.NET has no X11 channel support, so RickSSH uses a remote forward from the server's display port to your local X server plus `DISPLAY` in the shell. Same result, no server changes.
- **Jump hosts**: the gateway connection opens a local forward to the target; the target's SSH runs through it end to end. Chains of up to 5 hops.
- **VS Code**: `Code --folder-uri vscode-remote://ssh-remote+user@host/folder` (a hex-encoded JSON authority carries a non-standard port).

## 14. One codebase, three operating systems

```mermaid
flowchart TB
    UI["Same UI (web/)"] --- BR["Same bridge (RickSSH.Host)"] --- CORE["Same engine (RickSSH.Core)"]
    BR --- IF{{"IHostPlatform<br/>PostString · PostJson · RunOnUi<br/>clipboard · dialogs · OpenExternal"}}
    IF --> W["Windows: Win32Platform<br/>WebView2 · own message loop<br/>Win32 clipboard & dialogs · DPAPI"]
    IF --> P["Linux/macOS: PhotinoPlatform<br/>WebKitGTK / WKWebView<br/>wl-clipboard·xclip / pbcopy·JXA<br/>Secret Service / Keychain"]
```

The UI detects its host: WebView2 exposes `chrome.webview`, Photino exposes `window.external.sendMessage`. Everything above the `IHostPlatform` line is identical code. See [CROSS-PLATFORM.md](CROSS-PLATFORM.md).

## 15. The message protocol between UI and engine

| Direction | Message | Format |
|---|---|---|
| UI → engine | keystrokes / paste | `\u0001i<terminalId>\u0001<text>` |
| UI → engine | multi-exec input | `\u0001m<id1,id2,…>\u0001<text>` |
| UI → engine | rendered chars (flow control) | `\u0001a<terminalId>\u0001<count>` |
| UI → engine | terminal resized | `\u0001r<terminalId>\u0001<cols>,<rows>` |
| engine → UI | output | `\u0001o<terminalId>\u0001<text>` |
| UI → engine | request | `{"op":"rpc","id":7,"method":"term.open","params":{…}}` |
| engine → UI | response | `{"op":"rpcResult","id":7,"ok":true,"result":{…}}` |
| engine → UI | question (host key, password) | `{"op":"ask","id":3,"kind":"hostkey","data":{…}}` → `{"op":"answer","id":3,"value":true}` |
| engine → UI | events | `profiles`, `termClosed`, `cwd`, `xfer`, `toast`, `net`, `connLost` |
| UI → engine | dropped files | `drop` (+ paths, Windows) · `dropPaths` (Linux) · `blob`/`blobEnd` (streamed) |

The hot path uses plain strings with a control character prefix, so neither side parses JSON per keystroke or per output frame. Main RPC methods: `app.init`, `profiles.*`, `folders.*`, `spaces.*`, `term.open/close`, `sftp.*`, `clip.*`, `tunnels.*`, `keys.*`, `vscode.open`, `net.*`, `dialog.*`.
