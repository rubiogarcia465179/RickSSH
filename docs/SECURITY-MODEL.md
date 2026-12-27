# Security model: how RickSSH keeps your sessions safe

This document explains, layer by layer, what protects a RickSSH session, which algorithms are used and why, what "post-quantum" means here, and where your passwords and keys are stored. It is written to be learned from, so each section starts with the idea, then gives the details.

- [1. The big picture](#1-the-big-picture)
- [2. The SSH protocol in three layers](#2-the-ssh-protocol-in-three-layers)
- [3. Algorithms RickSSH uses](#3-algorithms-rickssh-uses)
- [4. Post-quantum cryptography (PQC)](#4-post-quantum-cryptography-pqc)
- [5. Trusting the server: host keys](#5-trusting-the-server-host-keys)
- [6. Proving who you are: authentication](#6-proving-who-you-are-authentication)
- [7. Secrets at rest: the vault](#7-secrets-at-rest-the-vault)
- [8. Moving sessions to another PC: encrypted export](#8-moving-sessions-to-another-pc-encrypted-export)
- [9. Features with a security angle](#9-features-with-a-security-angle)
- [10. The UI sandbox](#10-the-ui-sandbox)
- [11. Threat model](#11-threat-model)
- [12. Try it yourself](#12-try-it-yourself)

---

## 1. The big picture

```mermaid
flowchart LR
    subgraph PC["Your computer"]
        UI["RickSSH UI<br/>(sandboxed web view)"] -- local messages --> ENG["SSH engine<br/>(SSH.NET)"]
        ENG -- reads secrets --> VAULT[("Vault<br/>DPAPI / Keychain / Secret Service")]
        ENG -- pins --> KH[("known_hosts.json")]
    end
    ENG == "SSH-2: encrypted + authenticated<br/>ML-KEM/NTRU Prime + X25519 key exchange<br/>AES-GCM / ChaCha20-Poly1305" ==> SRV["SSH server<br/>(OpenSSH, any OS)"]
```

Three questions decide whether a connection is safe:

1. **Is anyone able to read or change the traffic?** The transport layer prevents it: a fresh key per connection, authenticated encryption, and with post-quantum key exchange this holds even against a future quantum computer.
2. **Am I talking to the real server?** The server proves it with its host key, and RickSSH remembers that key (trust on first use).
3. **Is it really me?** You prove it with a private key (best) or a password, sent only inside the encrypted channel.

RickSSH does not invent cryptography. The SSH protocol is implemented by [SSH.NET](https://github.com/sshnet/SSH.NET); symmetric ciphers, hashes and DPAPI come from .NET, which uses the operating system's crypto libraries (CNG on Windows) with hardware AES. RickSSH's job is to choose strong options, store secrets correctly and make the safe path the easy one.

## 2. The SSH protocol in three layers

SSH-2 is defined in RFC 4251-4254. It is three protocols stacked on one TCP connection:

```mermaid
sequenceDiagram
    autonumber
    participant C as RickSSH (client)
    participant S as Server
    Note over C,S: Transport layer (RFC 4253)
    C->>S: version string "SSH-2.0-…"
    S->>C: version string
    C->>S: KEXINIT (my algorithm lists, in order of preference)
    S->>C: KEXINIT (its lists)
    Note over C,S: both pick the first client algorithm the server also supports
    C->>S: key exchange: client public values (X25519 + ML-KEM public key)
    S->>C: server public values + host key + signature over the exchange hash H
    Note over C: verify the signature with the host key, check the key is the pinned one
    Note over C,S: both derive keys from shared secret K and H, then NEWKEYS: everything is encrypted from here
    Note over C,S: User authentication (RFC 4252)
    C->>S: publickey: signature over the session id with your private key (or password / keyboard-interactive)
    S->>C: success
    Note over C,S: Connection protocol (RFC 4254): many channels on one connection
    C->>S: channel "session" + pty + shell (your terminal)
    C->>S: channel "session" + subsystem sftp (the file browser)
    C->>S: channel "direct-tcpip" (a local tunnel / jump host)
```

**Transport layer.** Negotiates algorithms, runs the key exchange, and authenticates the server. The key exchange produces a shared secret *K* that a passive listener cannot compute, and an exchange hash *H* over everything said so far (versions, algorithm lists, public values). The server signs *H* with its host key. Encryption and integrity keys are derived from *K* and *H*, so each connection has its own keys (*forward secrecy*: stealing the server's host key later does not decrypt today's recorded session). The first *H* becomes the **session id**.

**User authentication.** Runs inside the encrypted transport. With a key, you sign the session id with your private key; the private key never leaves your computer and the signature cannot be replayed on another connection. With a password, the password itself is sent, but only through the encrypted, server-authenticated channel.

**Connection protocol.** Multiplexes independent *channels* over the one connection: your shell, SFTP, tunnels, each with its own flow-control window. RickSSH uses this for speed: a second tab to the same server is just a new channel (2.6 ms), not a new connection.

## 3. Algorithms RickSSH uses

The client sends its preference lists; the first entry the server also supports wins. RickSSH reorders SSH.NET's defaults so the strongest and fastest are proposed first, and removes legacy algorithms unless a session enables **Allow legacy algorithms** (for old switches and routers). Implementation: `SshConnector.ApplyAlgorithmPolicy`.

### Key exchange (agrees on the session secret)

| Order | Algorithm | What it is |
|---|---|---|
| 1 | `mlkem768x25519-sha256` | **Hybrid PQC**: ML-KEM-768 (NIST FIPS 203) + X25519, combined with SHA-256. OpenSSH 9.9+; default in OpenSSH 10. |
| 2 | `sntrup761x25519-sha512` (and the `@openssh.com` alias) | **Hybrid PQC**: Streamlined NTRU Prime 761 + X25519, SHA-512. OpenSSH 8.5+; default in OpenSSH 9.0-9.9. |
| 3 | `curve25519-sha256` | Classic elliptic-curve Diffie-Hellman on Curve25519. Fast, constant-time, widely supported. |
| 4 | `ecdh-sha2-nistp256` | ECDH on NIST P-256, for servers without Curve25519. |
| then | `diffie-hellman-group14/16/18-sha256/512`, group exchange SHA-256 | Finite-field Diffie-Hellman, last resort. |
| off | `diffie-hellman-group1-sha1`, `group14-sha1`, `group-exchange-sha1` | SHA-1 based: removed unless legacy is allowed. |

### Host key (how the server proves its identity)

| Order | Algorithm | Notes |
|---|---|---|
| 1 | `ssh-ed25519` | EdDSA on Curve25519. Small, fast, deterministic signatures. |
| 2 | `ecdsa-sha2-nistp256` | ECDSA on P-256. |
| 3 | `rsa-sha2-512`, `rsa-sha2-256` | RSA with SHA-2 signatures (RFC 8332). |
| off | `ssh-rsa` (RSA with **SHA-1**), `ssh-dss` (DSA) | Removed unless legacy is allowed. |

### Encryption (protects the bytes)

| Order | Algorithm | Notes |
|---|---|---|
| 1 | `aes128-gcm@openssh.com` | AES in Galois/Counter Mode: encryption and integrity in one (AEAD). Uses the CPU's AES instructions (ARMv8 Crypto Extensions, x86 AES-NI), which makes it the fastest choice. |
| 2 | `aes256-gcm@openssh.com` | Same, 256-bit key. |
| 3 | `chacha20-poly1305@openssh.com` | AEAD designed for CPUs without AES hardware. |
| 4 | `aes128-ctr`, `aes256-ctr` | With a separate MAC (SHA-2 HMAC, preferably the "encrypt-then-MAC" `-etm` variants). |
| off | `3des-cbc`, `aes*-cbc`, `blowfish`, `arcfour`, `hmac-md5`, `hmac-sha1*` | Removed unless legacy is allowed. |

**What the status bar shows.** After connecting, the status bar shows **KEX** (the negotiated key exchange, marked **PQ** when it is a post-quantum hybrid) and **Cipher** (the encryption in use). Hover KEX for the full algorithm names and the server's host key type, which proved the server's identity and is pinned in `known_hosts.json`. In testing against OpenSSH 9.6 RickSSH negotiated `sntrup761x25519-sha512 / ssh-ed25519 / aes128-gcm@openssh.com`.

## 4. Post-quantum cryptography (PQC)

**Short answer: yes.** RickSSH protects session *confidentiality* with hybrid post-quantum key exchange whenever the server supports it, which every OpenSSH from 8.5 does. Authentication (host keys and your keys) is still classical, as it is everywhere in SSH today; the next sections explain why that is acceptable for now.

### Why it matters: "harvest now, decrypt later"

Elliptic-curve and RSA key exchange rely on problems (discrete logarithms, factoring) that a large quantum computer running Shor's algorithm could solve. Nobody can do that today, but an attacker can **record encrypted traffic now** and decrypt it years later, once such a computer exists. Anything that must stay secret for years (credentials typed into a shell, database dumps copied over SFTP, configuration with secrets) is exposed to that risk if the key exchange is classical.

### What a KEM is

PQ key exchange uses a **Key Encapsulation Mechanism**: the client sends a public key, the server uses it to *encapsulate* a random secret, and only the client's private key can *decapsulate* it. ML-KEM (formerly Kyber) is built on the hardness of lattice problems (Module Learning With Errors); NTRU Prime on a different lattice problem. No efficient quantum algorithm is known for either.

### Why "hybrid"

```mermaid
flowchart LR
    A["X25519 shared secret<br/>(classic, battle-tested)"] --> H["hash<br/>SHA-256 / SHA-512"]
    B["ML-KEM-768 or NTRU Prime<br/>shared secret (post-quantum)"] --> H
    H --> K["session secret K"]
```

Both exchanges run in the same handshake and their secrets are hashed together. An attacker must break **both** to learn *K*. If a flaw is ever found in the young PQ algorithm, the connection is still as strong as X25519; if a quantum computer breaks X25519, the PQ half still holds. That is why hybrids, not PQ alone, are what OpenSSH, TLS and Signal deploy.

### What is and is not quantum-safe in a RickSSH session

| Part | Algorithm | Quantum-safe? | Consequence |
|---|---|---|---|
| Session keys (confidentiality of all traffic) | ML-KEM / NTRU Prime + X25519 | **Yes** (when the server supports it) | Recorded sessions cannot be decrypted later. |
| Server identity | Ed25519 / ECDSA / RSA host keys | No | A future quantum attacker could impersonate a server, but only **live**, during a connection, and only by also intercepting your network. It cannot be done retroactively. |
| Your identity | your private key (ECDSA, Ed25519, RSA) | No | Same: a live forgery risk in the future, not a decryption risk. Passwords are protected by the PQ-secured channel. |
| Secrets on disk | AES-256-GCM, DPAPI | Yes, effectively | Grover's algorithm only halves symmetric key strength; 256-bit keys stay out of reach. |

SSH has no standardized post-quantum *signature* algorithm in mainstream servers yet (candidates such as ML-DSA are being worked on). When SSH.NET and OpenSSH add them, RickSSH can propose them the same way.

### What you need on the server

| Server | Post-quantum key exchange |
|---|---|
| OpenSSH 10.x | `mlkem768x25519-sha256` (default) |
| OpenSSH 9.9 | `mlkem768x25519-sha256`, `sntrup761x25519-sha512` |
| OpenSSH 8.5 – 9.8 | `sntrup761x25519-sha512` (default from 9.0) |
| Older OpenSSH, most network gear | none: RickSSH falls back to `curve25519-sha256` and the status bar does not say "PQ secure" |

## 5. Trusting the server: host keys

The key exchange proves the server holds the private half of its **host key**. It does not prove that the host key belongs to the server you meant. RickSSH answers that the same way OpenSSH does: **trust on first use (TOFU)** plus pinning.

```mermaid
flowchart TD
    A[Server presents host key] --> B{In RickSSH known_hosts<br/>for this host:port?}
    B -- same key --> OK[Connect]
    B -- never seen --> Q["Ask: 'Trust this server?'<br/>shows SHA256 fingerprint"]
    Q -- Trust --> P[Pin key, reconnect] --> OK
    Q -- Cancel --> X[Stop]
    B -- different key --> W["Red warning: host key CHANGED<br/>shows old and new fingerprints"]
    W -- you know why --> P
    W -- otherwise --> X
```

- **Where:** `known_hosts.json` in RickSSH's data folder, keyed by `[host]:port` and key type, storing the SHA-256 fingerprint. RickSSH never edits `~/.ssh/known_hosts`.
- **Check the fingerprint once.** On the server, `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` prints the fingerprint to compare with the dialog.
- **The question is asked outside the handshake.** An unknown key ends the first attempt; RickSSH asks you, pins the key, and reconnects. So reading the fingerprint can take as long as you like (asking inside the handshake would let its 10-second timeout expire).
- **One question at a time.** Opening several tabs to a new server asks once; the others see the pinned key.
- **The file browser's channel** accepts only the exact pinned key, never a prompt.
- **Changed key:** always a red, explicit warning; that is what a man-in-the-middle attack looks like (or a reinstalled server).
- To re-verify a server: right-click the session › **Forget host key**.

## 6. Proving who you are: authentication

| Method | How it works | Recommendation |
|---|---|---|
| **Public key** | Your private key signs the session id; the server checks it against `~/.ssh/authorized_keys`. Nothing secret crosses the network. | Best. Use it for everything you can. |
| **Password** | Sent inside the encrypted, server-verified channel. | Fine with strong, unique passwords; a compromised server learns it. |
| **SSH agent / security key** | The agent signs the session id; RickSSH never sees the private key. With a FIDO2 key each login needs a touch. | Best where you can. Agent *forwarding* is not offered: a server could use your keys. |
| **Keyboard-interactive** | The server asks questions (password, one-time code). RickSSH answers password prompts from the vault and asks you for anything else. | For 2FA/OTP setups. |

**Auto** mode uses the session's key if one is set (vault or file), then the password (saved, or asked once), then keyboard-interactive. If the key is refused and no password is saved, RickSSH asks for the password and tries again. Default keys in `~/.ssh` are **not** tried unless you pick one in the session: every refused key counts as a failed login attempt on the server (`MaxAuthTries`, fail2ban), and on servers that allow only `publickey,password` it used to end the login before the password was asked.

**Keys in RickSSH:**
- *Key file on disk:* RickSSH only reads it.
- *Key in the vault:* imported or generated keys are stored encrypted (section 7).
- *Generate new key:* ECDSA P-256 created by .NET's built-in crypto (accepted by every OpenSSH since 5.7; .NET has no built-in Ed25519 generator). The editor shows the OpenSSH public key line and its fingerprint; **Install on server** appends it to `~/.ssh/authorized_keys` over the open connection (`umask 077`, no duplicates).
- Passphrase-protected keys are supported; the passphrase can be saved in the vault.

Jump hosts: the connection to the target runs *through* an SSH channel on the gateway (`direct-tcpip`), end-to-end encrypted to the target; the gateway sees only ciphertext. Each hop verifies its own host key.

## 7. Secrets at rest: the vault

Passwords, key passphrases and vault-stored private keys live in `vault.bin`; sessions (hosts, users, folders) live in `sessions.json`, which **never contains a secret**. Each secret is encrypted on its own, so reading one never decrypts the others.

| OS | Protection | Who can decrypt |
|---|---|---|
| **Windows** | DPAPI, `CurrentUser` scope, plus RickSSH-specific entropy. `vault.bin` is in `%LOCALAPPDATA%\RickSSH` (machine-local: DPAPI blobs do not roam). | Only your Windows account on this PC (your login unlocks the DPAPI master key). |
| **macOS** | A random 256-bit master key stored in your login **Keychain**; secrets encrypted with AES-256-GCM. | Your macOS account, with the Keychain unlocked. |
| **Linux** | A random 256-bit master key in the desktop keyring via the **Secret Service** API (GNOME Keyring, KWallet; `secret-tool`); secrets encrypted with AES-256-GCM. If no keyring exists, the key goes into `vault.key`, readable only by your user (mode 0600). | Your user session (keyring unlocked). The file fallback protects against other users only. |

AES-GCM blob layout: `version (1) | nonce (12) | tag (16) | ciphertext`. A wrong key or a modified byte fails authentication instead of producing garbage.

**Why no master password by default?** You asked for one double-click to connect. Using the OS keystore gives the same protection as your login (the vault opens only for you, on your machine) without typing anything. The trade-off: anything already running as *your* user can, in principle, ask the OS to decrypt it, just as it could read your browser's saved passwords. An optional master password is a possible addition.

**In memory:** secrets are decrypted only while connecting; decrypted byte buffers are zeroed after use. .NET strings cannot be wiped, so a password exists as a string briefly during authentication; this is a known limitation of managed runtimes.

## 8. Moving sessions to another PC: encrypted export

DPAPI and Keychain secrets only open on the machine that made them, so **Export sessions** re-encrypts everything with a passphrase you choose:

- Key derivation: **PBKDF2-HMAC-SHA256, 600,000 iterations** (OWASP 2023 guidance), 16-byte random salt, 256-bit key.
- Encryption: **AES-256-GCM**, 12-byte random nonce, 16-byte tag. A wrong passphrase or a modified file fails to decrypt.
- Secrets are included only if you choose so.
- Import never overwrites: sessions get new ids; tabs are matched by name.

### Sync between computers

The sync file uses the same encryption, in a folder you choose, so the service behind it (OneDrive, Dropbox...) sees only ciphertext, its size and when it changes. The passphrase must have 12 characters or more and is kept in the vault, as is the record of the last sync. Someone who can write to the folder can delete the file or bring back an old copy, which the next sync repairs from what each computer has; they can't read it or put in sessions of their own without the passphrase. Host keys are not synced: each computer checks its servers itself.

## 9. Features with a security angle

| Feature | What it does | Safety notes |
|---|---|---|
| **Folder tracking (shell integration)** | After the first prompt, types one line into *your* shell defining a function that reports the current folder (OSC 7) on each prompt, and, if the prompt has no colours, gives it colours. | Nothing is written to the server's disk. The line starts with a space (kept out of history by the common `HISTCONTROL=ignorespace`). Auto mode only targets Unix OpenSSH servers; turn it off per session. |
| **X11 forwarding** | A remote forward from the server's loopback port 6000+N to your local X server, with `DISPLAY=localhost:N` set in the shell. | Other users **on the server** could connect to that loopback port and reach your X server (there is no X auth cookie). Enable it only on servers you trust. |
| **Tunnels** | `-L`, `-R`, `-D` via SSH.NET. | Local listeners bind to `127.0.0.1` by default; binding to `0.0.0.0` exposes the tunnel to your network. |
| **Clipboard** | Paste uses bracketed paste; OSC 52 lets remote programs set your clipboard. | Bracketed paste stops a pasted newline from running a command by surprise in modern shells. OSC 52 is write-only (remote programs cannot read your clipboard). |
| **VS Code button** | Starts VS Code Remote-SSH with a `vscode-remote://` URI. | VS Code makes its own connection with the system OpenSSH and its own `~/.ssh/known_hosts`; RickSSH's vault is not shared with it. |
| **Local shells** | PowerShell, Command Prompt or WSL in a Windows pseudo console. | They run as you. A session can only name an installed shell, never a command, so an imported or synced file can't start another program. |
| **Pictures** | Sixel and iTerm2 pictures are decoded in the web view. | At most 32 MB per terminal. The page's policy allows WebAssembly for the decoder, and still no script from outside. |
| **Public IP lookup** | Only when you click "Show public IP": one HTTPS request to `api.ipify.org`. | Local addresses are read from the OS; nothing is sent otherwise. |

## 10. The UI sandbox

The interface is a local web page in WebView2 (Windows), WebKitGTK (Linux) or WKWebView (macOS):

- Served from the app folder through a private origin (`https://rickssh.local/` or `app://localhost/`), never the network. Content Security Policy `default-src 'self'`.
- It cannot navigate away; links open in your default browser and only `http`/`https` are allowed.
- It has no direct file or network access: everything goes through a fixed set of messages to the .NET side, which validates them (e.g. dropped file chunks cannot escape their temporary folder).
- Developer tools, browser shortcuts, autofill and password saving are disabled.

## 11. Threat model

| Threat | Covered? | How |
|---|---|---|
| Someone on the network reads or changes traffic | Yes | AEAD encryption, keys from (PQ-hybrid) key exchange |
| Recorded traffic decrypted by a future quantum computer | Yes, with OpenSSH 8.5+ servers | Hybrid ML-KEM / NTRU Prime key exchange |
| Man-in-the-middle impersonating a server | Yes, after first use | Host key pinning; changed key = hard stop |
| Man-in-the-middle on the very first connection | Only if you check the fingerprint | TOFU, like OpenSSH |
| Another user on this computer reads your saved passwords | Yes | DPAPI / Keychain / Secret Service are per user |
| Malware running as you | No | No desktop app can fully defend against it |
| A stolen laptop | Depends on disk encryption and your login | Use BitLocker / FileVault / LUKS |
| A compromised server | No | It sees your session; use keys, not passwords |
| Downgrade to weak algorithms | Yes | Weak algorithms are not offered unless legacy is allowed |

## 12. Try it yourself

```bash
ssh -Q kex                      # key exchanges your OpenSSH supports (look for mlkem768x25519 / sntrup761x25519)
ssh -vv user@server 2>&1 | grep -E "kex: algorithm|host key algorithm|cipher"   # what a connection negotiated
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub    # on the server: the fingerprint RickSSH shows on first connect
sshd -T | grep -E "^kexalgorithms|^ciphers|^hostkeyalgorithms"   # on the server, as root: what it offers
```

**Glossary.** *AEAD*: encryption that also detects tampering. *Forward secrecy*: past sessions stay safe even if long-term keys leak later. *KEM*: key encapsulation mechanism, the PQ way to agree on a secret. *Hybrid*: classic + PQ secrets combined so both must be broken. *TOFU*: trust on first use. *DPAPI*: Windows' per-user data protection API. *PBKDF2*: a deliberately slow function that turns a passphrase into a key.
