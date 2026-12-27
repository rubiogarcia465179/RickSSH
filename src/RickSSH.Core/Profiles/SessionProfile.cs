namespace RickSSH.Core.Profiles;

public enum AuthKind
{
    /// <summary>Try saved key(s), then saved password, then keyboard-interactive.</summary>
    Auto,
    Password,
    PrivateKey,
    KeyboardInteractive,
    /// <summary>A key held by the SSH agent, including hardware security keys.</summary>
    Agent,
}

public enum TunnelKind
{
    /// <summary>-L: listen locally, connect from the server.</summary>
    Local,
    /// <summary>-R: listen on the server, connect from this PC.</summary>
    Remote,
    /// <summary>-D: local SOCKS proxy that exits at the server.</summary>
    Dynamic,
}

public enum ShellIntegrationMode
{
    /// <summary>On for OpenSSH servers on Unix-like systems, off otherwise.</summary>
    Auto,
    On,
    Off,
}

public sealed class TunnelSpec
{
    public string Id { get; set; } = Ids.New();
    public TunnelKind Kind { get; set; } = TunnelKind.Local;
    public string BindHost { get; set; } = "127.0.0.1";
    public int BindPort { get; set; }
    public string? DestHost { get; set; }
    public int DestPort { get; set; }
    public bool AutoStart { get; set; } = true;
    public string? Description { get; set; }
}

public sealed class X11Settings
{
    public bool Enabled { get; set; }

    /// <summary>Display number of the local X server (VcXsrv/X410/...), usually 0 = TCP 6000.</summary>
    public int LocalDisplay { get; set; }

    /// <summary>Display number exposed on the server, 10 = TCP 6010 on the server's loopback.</summary>
    public int RemoteDisplay { get; set; } = 10;
}

public sealed class AdvancedSettings
{
    public string TerminalType { get; set; } = "xterm-256color";
    public int KeepAliveSeconds { get; set; } = 30;
    public int ConnectTimeoutSeconds { get; set; } = 10;
    public ShellIntegrationMode ShellIntegration { get; set; } = ShellIntegrationMode.Auto;
    public string? StartupCommand { get; set; }
    public bool AutoReconnect { get; set; } = true;
    public bool PreferFastCiphers { get; set; } = true;
    /// <summary>Re-enable SHA-1, CBC ciphers and ssh-rsa/DSA signatures for very old servers and network gear.</summary>
    public bool AllowLegacyAlgorithms { get; set; }
    /// <summary>Open a separate TCP connection per tab instead of multiplexing channels.</summary>
    public bool AlwaysNewConnection { get; set; }
    /// <summary>Run the shell in tmux on the server, so it survives a lost connection.</summary>
    public bool Persistent { get; set; }
    public Dictionary<string, string> Environment { get; set; } = new();
}

/// <summary>
/// One machine on the way to a session (SSH Bridge): either a saved session, or typed in place with
/// its own user (its password lives in the vault under <see cref="SecretId"/>).
/// </summary>
public sealed class BridgeHop
{
    public string Id { get; set; } = Ids.New();

    /// <summary>A saved session to log in through; null = the host/user below.</summary>
    public string? SessionId { get; set; }

    public string Host { get; set; } = "";
    public int Port { get; set; } = 22;
    public string Username { get; set; } = "";
    public bool HasSavedPassword { get; set; }

    /// <summary>Vault id of a typed-in bridge: under its session, so deleting or duplicating the session covers it.</summary>
    public static string SecretId(string sessionId, string hopId) => $"{sessionId}:hop-{hopId}";
}

public sealed class SessionProfile
{
    public string Id { get; set; } = Ids.New();
    public string Name { get; set; } = "New session";
    public string Host { get; set; } = "";
    public int Port { get; set; } = 22;
    public string Username { get; set; } = "";
    public string? FolderId { get; set; }

    /// <summary>The session tab (Work, Home, Local, VPN, ...) it belongs to; null = only under "All".</summary>
    public string? SpaceId { get; set; }

    public AuthKind Auth { get; set; } = AuthKind.Auto;

    /// <summary>With <see cref="AuthKind.Agent"/>: the fingerprint of the key to use; null = the agent's first keys.</summary>
    public string? AgentKey { get; set; }

    /// <summary>A shell of this computer instead of a server (<see cref="Local.LocalShells"/>). Never saved.</summary>
    public string? LocalShell { get; set; }

    /// <summary>Path of a private key file on disk (read only; RickSSH never modifies it).</summary>
    public string? PrivateKeyPath { get; set; }

    /// <summary>Public key line (OpenSSH format) for the configured key, shown in the editor.</summary>
    public string? PublicKey { get; set; }

    /// <summary>Another saved session used as an SSH gateway (jump host). Chains are allowed.</summary>
    public string? JumpSessionId { get; set; }

    /// <summary>SSH bridges in order from this PC outwards; when set, used instead of <see cref="JumpSessionId"/>.</summary>
    public List<BridgeHop> Bridges { get; set; } = new();

    /// <summary>The bridges to go through: the list, or the older single bridge.</summary>
    public IReadOnlyList<BridgeHop> Route() =>
        Bridges.Count > 0 ? Bridges : JumpSessionId is { } j ? [new BridgeHop { Id = "jump", SessionId = j }] : [];

    public List<TunnelSpec> Tunnels { get; set; } = new();
    public X11Settings X11 { get; set; } = new();
    public AdvancedSettings Advanced { get; set; } = new();
    public string? Color { get; set; }

    /// <summary>Position among its siblings when the session list uses your own order (drag and drop).</summary>
    public int SortOrder { get; set; }
    public string? Notes { get; set; }
    public DateTimeOffset? LastConnected { get; set; }

    // Mirrors of what the vault holds, so the UI can show "saved" without reading secrets.
    public bool HasSavedPassword { get; set; }
    public bool HasSavedPassphrase { get; set; }
    public bool HasVaultKey { get; set; }
}

public sealed class SessionFolder
{
    public string Id { get; set; } = Ids.New();
    public string Name { get; set; } = "New folder";
    public string? ParentId { get; set; }

    /// <summary>Session tab of the folder. Subfolders and the sessions inside always share it.</summary>
    public string? SpaceId { get; set; }

    public bool Expanded { get; set; } = true;

    /// <summary>Position among its siblings when the session list uses your own order (drag and drop).</summary>
    public int SortOrder { get; set; }
}

/// <summary>A tab of the session manager (Work, Home, Local, VPN, ...).</summary>
public sealed class SessionSpace
{
    public string Id { get; set; } = Ids.New();
    public string Name { get; set; } = "New tab";
}

public sealed class ProfileDocument
{
    public const int CurrentVersion = 2;

    public int Version { get; set; } = CurrentVersion;
    public List<SessionSpace> Spaces { get; set; } = new();
    public List<SessionFolder> Folders { get; set; } = new();
    public List<SessionProfile> Sessions { get; set; } = new();
}

public static class Ids
{
    public static string New() => Guid.NewGuid().ToString("N")[..12];
}
