using System.Net;
using System.Text;
using Renci.SshNet;
using Renci.SshNet.Common;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;

namespace RickSSH.Core.Ssh;

/// <summary>
/// Turns a saved profile into an authenticated SSH.NET client: resolves the host once, builds
/// the auth methods from the vault, verifies the host key, and chains through jump hosts.
/// </summary>
public sealed class SshConnector
{
    // Fastest first. AES-GCM uses the CPU's AES instructions (x64 AES-NI, ARMv8 Crypto) through
    // .NET; chacha20 is the best choice on CPUs without them. Both are AEAD, so no separate MAC.
    private static readonly string[] FastCiphers =
    [
        "aes128-gcm@openssh.com",
        "aes256-gcm@openssh.com",
        "chacha20-poly1305@openssh.com",
        "aes128-ctr",
        "aes256-ctr",
    ];

    // Hybrid post-quantum key exchange first (ML-KEM-768 / NTRU Prime + X25519): a recorded
    // session stays confidential even against a future quantum computer, and it is never weaker
    // than plain X25519 because both secrets are combined. Then the classic modern curves.
    private static readonly string[] KexOrder =
    [
        "mlkem768x25519-sha256",
        "sntrup761x25519-sha512",
        "sntrup761x25519-sha512@openssh.com",
        "curve25519-sha256",
        "curve25519-sha256@libssh.org",
        "ecdh-sha2-nistp256",
    ];

    private static readonly string[] HostKeyOrder = ["ssh-ed25519", "ecdsa-sha2-nistp256", "rsa-sha2-512", "rsa-sha2-256"];

    private const int MaxJumpDepth = 5;

    private static readonly SemaphoreSlim PromptGate = new(1, 1);

    private readonly ProfileStore _store;
    private readonly CredentialVault _vault;
    private readonly KnownHostsStore _knownHosts;
    private readonly IConnectPrompts _prompts;

    public SshConnector(ProfileStore store, CredentialVault vault, KnownHostsStore knownHosts, IConnectPrompts prompts)
    {
        _store = store;
        _vault = vault;
        _knownHosts = knownHosts;
        _prompts = prompts;
    }

    public Task<SshConnection> ConnectAsync(SessionProfile profile, CancellationToken ct) =>
        ConnectAsync(profile, depth: 0, via: null, ct);

    /// <summary>
    /// Logs in to each SSH bridge in turn (each one through the one before), then to the session.
    /// <paramref name="via"/> is the bridge already reached; a session reached that way does not
    /// follow its own bridges again.
    /// </summary>
    private async Task<SshConnection> ConnectAsync(SessionProfile profile, int depth, SshConnection? via, CancellationToken ct)
    {
        if (depth > MaxJumpDepth)
        {
            throw new InvalidOperationException("The SSH bridge chain is too long or loops back on itself.");
        }

        var jump = via;
        if (jump is null)
        {
            try
            {
                foreach (var hop in profile.Route())
                {
                    var hopProfile = hop.SessionId is { } id
                        ? _store.Get(id) ?? throw new InvalidOperationException("An SSH bridge session no longer exists: check the SSH Bridge page.")
                        : HopProfile(profile, hop);
                    jump = await ConnectAsync(hopProfile, depth + 1, jump, ct).ConfigureAwait(false);
                }
            }
            catch
            {
                jump?.Dispose();
                throw;
            }
        }

        string connectHost;
        int connectPort;
        string groupAddress;

        if (jump is not null)
        {
            // Tunnel to the target through the bridge; SSH.NET then talks to the local end.
            var forward = new ForwardedPortLocal("127.0.0.1", 0, profile.Host, (uint)profile.Port);
            jump.Client.AddForwardedPort(forward);
            forward.Start();
            connectHost = "127.0.0.1";
            connectPort = (int)forward.BoundPort;
            groupAddress = profile.Host;
        }
        else
        {
            connectHost = await ResolveAsync(profile.Host, ct).ConfigureAwait(false);
            connectPort = profile.Port;
            groupAddress = connectHost;
        }

        var secrets = await CollectSecretsAsync(profile).ConfigureAwait(false);
        ConnectionInfo MakeInfo() => BuildConnectionInfo(profile, connectHost, connectPort, secrets);

        SshClient client;
        try
        {
            try
            {
                client = await ConnectVerifiedAsync(profile, MakeInfo, ct).ConfigureAwait(false);
            }
            catch (SshAuthenticationException) when (profile.Auth == AuthKind.Auto && secrets.Password is null && secrets.Keys.Count > 0)
            {
                // The session's key was refused and no password is saved: ask for it and try again, like OpenSSH.
                var answer = await _prompts.AskSecretAsync(profile.Name, $"The key was refused. Password for {profile.Username}@{profile.Host}", offerSave: CanSave(profile)).ConfigureAwait(false)
                             ?? throw new OperationCanceledException("Login cancelled.");
                secrets.Password = answer.Value;
                secrets.SavePassword = answer.Save;
                client = await ConnectVerifiedAsync(profile, MakeInfo, ct).ConfigureAwait(false);
            }
        }
        catch
        {
            jump?.Dispose();
            throw;
        }

        // Only save what the user agreed to save, and only after it actually worked.
        if (secrets.SavePassword && secrets.Password is not null && CanSave(profile))
        {
            _vault.Set(SecretKeys.Password(profile.Id), secrets.Password);
            if (HopOwner(profile) is { } owner)
            {
                _store.SetBridgePasswordFlag(owner.SessionId, owner.HopId, true);
            }
            else
            {
                _store.SetSecretFlags(profile.Id, true, _vault.Has(SecretKeys.Passphrase(profile.Id)), _vault.Has(SecretKeys.PrivateKey(profile.Id)));
            }
        }

        if (HopOwner(profile) is null)
        {
            _store.Touch(profile.Id);
        }

        SftpClient MakeSftp()
        {
            var sftp = new SftpClient(MakeInfo()) { BufferSize = 256 * 1024, OperationTimeout = TimeSpan.FromSeconds(60) };
            // Same server, already verified by the terminal connection: only accept that exact key.
            sftp.HostKeyReceived += (_, e) => e.CanTrust = IsTrusted(profile, e, out var _);
            return sftp;
        }

        return new SshConnection(profile, client, MakeSftp, groupAddress, jump);
    }

    private const string HopMark = ":hop-";

    /// <summary>A typed-in bridge, as a session of its own for the login code (never stored as one).</summary>
    private static SessionProfile HopProfile(SessionProfile owner, BridgeHop hop) => new()
    {
        Id = BridgeHop.SecretId(owner.Id, hop.Id),
        Name = $"{owner.Name}: bridge {hop.Host}",
        Host = hop.Host,
        Port = hop.Port,
        Username = hop.Username,
        Auth = AuthKind.Auto,
        Advanced = owner.Advanced,
    };

    private static (string SessionId, string HopId)? HopOwner(SessionProfile p)
    {
        var i = p.Id.IndexOf(HopMark, StringComparison.Ordinal);
        return i < 0 ? null : (p.Id[..i], p.Id[(i + HopMark.Length)..]);
    }

    /// <summary>Quick-connect sessions save nothing; a typed-in bridge saves like its session.</summary>
    private bool CanSave(SessionProfile p) => !_store.IsTransient(HopOwner(p)?.SessionId ?? p.Id);

    private static async Task<string> ResolveAsync(string host, CancellationToken ct)
    {
        if (IPAddress.TryParse(host, out _))
        {
            return host;
        }

        var addresses = await Dns.GetHostAddressesAsync(host, ct).ConfigureAwait(false);
        // Prefer IPv4: it is what people type and see, so split-view groups read naturally.
        var pick = addresses.FirstOrDefault(a => a.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
                   ?? addresses.FirstOrDefault()
                   ?? throw new InvalidOperationException($"Could not resolve {host}.");
        return pick.ToString();
    }

    /// <summary>
    /// Connects, checking the host key against the known-hosts store. An unknown or changed key is
    /// rejected inside the handshake, the user is asked outside it, and if they trust the key we
    /// connect again. Asking inside the handshake would let SSH.NET's handshake timeout expire
    /// while the user is still reading the fingerprint.
    /// </summary>
    private async Task<SshClient> ConnectVerifiedAsync(SessionProfile profile, Func<ConnectionInfo> makeInfo, CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            HostKeyInfo? rejected = null;
            HostKeyStatus rejectedStatus = HostKeyStatus.Unknown;
            string? previous = null;
            var client = new SshClient(makeInfo())
            {
                KeepAliveInterval = TimeSpan.FromSeconds(Math.Max(0, profile.Advanced.KeepAliveSeconds)),
            };
            client.HostKeyReceived += (_, e) =>
            {
                e.CanTrust = IsTrusted(profile, e, out var check);
                if (!e.CanTrust)
                {
                    rejected = check.Info;
                    rejectedStatus = check.Status;
                    previous = check.Previous;
                }
            };

            try
            {
                await client.ConnectAsync(ct).ConfigureAwait(false);
                return client;
            }
            catch (Exception) when (rejected is not null && attempt == 0)
            {
                client.Dispose();
                // One question at a time: when several tabs open the same new server together,
                // the user answers once and the others see the key is now trusted.
                await PromptGate.WaitAsync(ct).ConfigureAwait(false);
                try
                {
                    if (_knownHosts.Check(rejected, out _) != HostKeyStatus.Trusted)
                    {
                        if (!await _prompts.ConfirmHostKeyAsync(rejected, rejectedStatus, previous).ConfigureAwait(false))
                        {
                            throw new OperationCanceledException("Host key not trusted; connection cancelled.");
                        }

                        _knownHosts.Trust(rejected);
                    }
                }
                finally
                {
                    PromptGate.Release();
                }
            }
            catch
            {
                client.Dispose();
                throw;
            }
        }
    }

    private bool IsTrusted(SessionProfile profile, HostKeyEventArgs e, out (HostKeyInfo Info, HostKeyStatus Status, string? Previous) check)
    {
        var info = new HostKeyInfo(profile.Host, profile.Port, e.HostKeyName, e.FingerPrintSHA256, e.KeyLength);
        var status = _knownHosts.Check(info, out var previous);
        check = (info, status, previous);
        return status == HostKeyStatus.Trusted;
    }

    private sealed class Secrets
    {
        public string? Password;
        public bool SavePassword;
        public List<IPrivateKeySource> Keys = new();
    }

    private async Task<Secrets> CollectSecretsAsync(SessionProfile p)
    {
        var s = new Secrets { Password = _vault.Get(SecretKeys.Password(p.Id)) };
        var passphrase = _vault.Get(SecretKeys.Passphrase(p.Id));

        if (p.Auth is AuthKind.PrivateKey or AuthKind.Auto)
        {
            var keyText = _vault.Get(SecretKeys.PrivateKey(p.Id));
            if (keyText is null && !string.IsNullOrWhiteSpace(p.PrivateKeyPath) && File.Exists(p.PrivateKeyPath))
            {
                keyText = await File.ReadAllTextAsync(p.PrivateKeyPath).ConfigureAwait(false);
            }

            // Only the key set in the session. Default keys (~/.ssh/id_rsa...) are not tried on their own:
            // a refused key is a failed login attempt, and on servers that allow only publickey,password
            // (Ubuntu 22.04+) it used to end in "Permission denied (publickey)" before the password was asked.
            if (keyText is not null)
            {
                s.Keys.Add(await LoadKeyAsync(p, keyText, passphrase).ConfigureAwait(false));
            }
        }

        if (p.Auth == AuthKind.Agent)
        {
            s.Keys.AddRange((await AgentKeysAsync(p).ConfigureAwait(false)).Select(k => new AgentKeySource(k, p.Advanced.AllowLegacyAlgorithms, AnnounceSignature)));
        }

        // Password sessions, and Automatic ones without a key: the password is the way in, so ask for
        // it up front (keyboard-interactive reuses it for "Password:" prompts).
        if (s.Password is null && (p.Auth == AuthKind.Password || p.Auth == AuthKind.Auto && s.Keys.Count == 0))
        {
            var answer = await _prompts.AskSecretAsync(p.Name, $"Password for {p.Username}@{p.Host}", offerSave: CanSave(p)).ConfigureAwait(false)
                         ?? throw new OperationCanceledException("Login cancelled.");
            s.Password = answer.Value;
            s.SavePassword = answer.Save;
        }

        return s;
    }

    /// <summary>Servers usually close the connection at the sixth failed attempt, and each refused key is one.</summary>
    private const int MaxAgentKeys = 5;

    private static async Task<List<AgentKey>> AgentKeysAsync(SessionProfile p)
    {
        var keys = (await SshAgent.ListAsync().ConfigureAwait(false)).Where(k => SshAgent.Algorithms(k.Type, p.Advanced.AllowLegacyAlgorithms).Length > 0).ToList();
        if (p.AgentKey is { Length: > 0 } chosen)
        {
            return keys.Where(k => k.Fingerprint == chosen).Take(1).ToList() is { Count: > 0 } one
                ? one
                : throw new InvalidOperationException("The SSH agent does not hold this session's key now. Unlock the agent or add the key (ssh-add), or choose another in Edit session › Authentication.");
        }

        return keys.Count > 0 ? keys.Take(MaxAgentKeys).ToList() : throw new InvalidOperationException("The SSH agent holds no keys. Add one with ssh-add.");
    }

    private void AnnounceSignature(AgentKey key)
    {
        if (key.Hardware)
        {
            _prompts.Tell("Touch your security key to log in.");
        }
    }

    private async Task<IPrivateKeySource> LoadKeyAsync(SessionProfile p, string keyText, string? passphrase)
    {
        try
        {
            return new PrivateKeyFile(new MemoryStream(Encoding.UTF8.GetBytes(keyText)), passphrase);
        }
        catch (SshPassPhraseNullOrEmptyException)
        {
        }
        catch (SshException) when (passphrase is not null)
        {
            // Saved passphrase no longer matches; ask again.
        }

        var answer = await _prompts.AskSecretAsync(p.Name, "Passphrase for the private key", offerSave: CanSave(p)).ConfigureAwait(false)
                     ?? throw new OperationCanceledException("Login cancelled.");
        var key = new PrivateKeyFile(new MemoryStream(Encoding.UTF8.GetBytes(keyText)), answer.Value);
        if (answer.Save && CanSave(p) && HopOwner(p) is null)
        {
            _vault.Set(SecretKeys.Passphrase(p.Id), answer.Value);
            _store.SetSecretFlags(p.Id, _vault.Has(SecretKeys.Password(p.Id)), true, _vault.Has(SecretKeys.PrivateKey(p.Id)));
        }

        return key;
    }

    private ConnectionInfo BuildConnectionInfo(SessionProfile p, string host, int port, Secrets s)
    {
        var methods = new List<AuthenticationMethod>();
        if (s.Keys.Count > 0)
        {
            methods.Add(new PrivateKeyAuthenticationMethod(p.Username, s.Keys.ToArray()));
        }

        if (s.Password is not null)
        {
            methods.Add(new PasswordAuthenticationMethod(p.Username, s.Password));
        }

        // Many servers only offer keyboard-interactive for passwords (PAM). Answer password-looking
        // prompts with the saved password and ask the user for anything else (OTP codes). A password typed here
        // is kept for this connection, so the file browser and reconnects don't ask again, and it's saved if
        // the user chose to after the login works.
        var kbd = new KeyboardInteractiveAuthenticationMethod(p.Username);
        kbd.AuthenticationPrompt += (_, e) =>
        {
            foreach (var prompt in e.Prompts)
            {
                var isPassword = prompt.Request.Contains("assword", StringComparison.OrdinalIgnoreCase);
                if (isPassword && s.Password is not null)
                {
                    prompt.Response = s.Password;
                    continue;
                }

                if (isPassword)
                {
                    var typed = _prompts.AskSecretAsync(p.Name, $"Password for {p.Username}@{p.Host}", offerSave: CanSave(p)).GetAwaiter().GetResult();
                    if (typed is not null)
                    {
                        s.Password = typed.Value;
                        s.SavePassword = typed.Save;
                    }

                    prompt.Response = typed?.Value ?? "";
                    continue;
                }

                var answer = _prompts.AskSecretAsync(p.Name, prompt.Request.Trim(), offerSave: false).GetAwaiter().GetResult();
                prompt.Response = answer?.Value ?? "";
            }
        };
        methods.Add(kbd);

        if (methods.Count == 1 && p.Auth == AuthKind.PrivateKey)
        {
            throw new InvalidOperationException("No private key is configured for this session.");
        }

        var info = new ConnectionInfo(host, port, p.Username, methods.ToArray())
        {
            Timeout = TimeSpan.FromSeconds(Math.Clamp(p.Advanced.ConnectTimeoutSeconds, 2, 120)),
            Encoding = Encoding.UTF8,
        };

        ApplyAlgorithmPolicy(info, p.Advanced);
        return info;
    }

    /// <summary>Post-quantum first, fast AEAD ciphers, and no SHA-1/CBC/DSA unless the session allows legacy.</summary>
    internal static void ApplyAlgorithmPolicy(ConnectionInfo info, AdvancedSettings a)
    {
        PreferFirst(info.KeyExchangeAlgorithms, KexOrder);
        PreferFirst(info.HostKeyAlgorithms, HostKeyOrder);
        if (a.PreferFastCiphers)
        {
            PreferFirst(info.Encryptions, FastCiphers);
        }

        if (!a.AllowLegacyAlgorithms)
        {
            RemoveWhere(info.KeyExchangeAlgorithms, k => k.Contains("sha1", StringComparison.Ordinal));
            RemoveWhere(info.Encryptions, k => k.Contains("cbc", StringComparison.Ordinal) || k.Contains("3des", StringComparison.Ordinal) || k.StartsWith("arcfour", StringComparison.Ordinal) || k.StartsWith("blowfish", StringComparison.Ordinal) || k.StartsWith("cast", StringComparison.Ordinal));
            RemoveWhere(info.HmacAlgorithms, k => k.Contains("md5", StringComparison.Ordinal) || k.StartsWith("hmac-sha1", StringComparison.Ordinal) || k.StartsWith("hmac-ripemd", StringComparison.Ordinal));
            RemoveWhere(info.HostKeyAlgorithms, k => k is "ssh-dss" or "ssh-rsa" || k.StartsWith("ssh-rsa-cert", StringComparison.Ordinal) || k.StartsWith("ssh-dss", StringComparison.Ordinal));
        }
    }

    internal static void RemoveWhere<T>(IDictionary<string, T> table, Func<string, bool> drop)
    {
        foreach (var k in table.Keys.Where(drop).ToList())
        {
            table.Remove(k);
        }
    }

    /// <summary>Reorders an algorithm table so the listed names are proposed first.</summary>
    internal static void PreferFirst<T>(IDictionary<string, T> table, IEnumerable<string> preferred)
    {
        var all = table.ToList();
        table.Clear();
        foreach (var name in preferred)
        {
            var hit = all.FindIndex(kv => kv.Key == name);
            if (hit >= 0)
            {
                table.Add(all[hit].Key, all[hit].Value);
                all.RemoveAt(hit);
            }
        }

        foreach (var kv in all)
        {
            table.Add(kv.Key, kv.Value);
        }
    }
}
