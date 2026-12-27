using System.Collections.Concurrent;
using RickSSH.Core.Local;
using RickSSH.Core.Profiles;
using RickSSH.Core.Ssh;
using RickSSH.Core.Terminal;

namespace RickSSH.Core;

public sealed record TerminalInfo(
    string Id,
    string ProfileId,
    string Name,
    string Host,
    string GroupAddress,
    string ServerVersion,
    string Cipher,
    string KeyExchange,
    string HostKeyAlgorithm,
    bool PostQuantum,
    bool ShellIntegration,
    /// <summary>A shell of this PC: the Windows build number, which tells the UI how its console wraps lines. 0 = a server.</summary>
    int LocalBuild = 0);

/// <summary>
/// Owns live connections and terminals. Tabs of the same profile share one SSH connection
/// (one channel each); a connection closes when its last tab closes.
/// </summary>
public sealed class SessionManager : IDisposable
{
    private readonly SshConnector _connector;
    private readonly ProfileStore _store;
    private readonly ITerminalSink _sink;
    private readonly ConcurrentDictionary<string, TerminalSession> _terminals = new();
    private readonly ConcurrentDictionary<string, string> _terminalPool = new();
    private readonly Dictionary<string, Pooled> _pool = new();
    private readonly object _gate = new();

    public SessionManager(SshConnector connector, ProfileStore store, ITerminalSink sink)
    {
        _connector = connector;
        _store = store;
        _sink = new SinkWrapper(sink, this);
    }

    /// <summary>Raised when a connection's state changes in a way the UI may want to show (tunnels).</summary>
    public event Action<string, Exception>? ConnectionLost;

    private sealed class Pooled
    {
        public required Task<SshConnection> Connection;
        public int Refs;
    }

    public async Task<TerminalInfo> OpenTerminalAsync(string profileId, int cols, int rows, bool forceNewConnection, CancellationToken ct, bool colorPrompt = false, int slot = 1)
    {
        var profile = _store.Get(profileId) ?? throw new KeyNotFoundException("Session not found.");
        if (profile.LocalShell is { } shell)
        {
            return OpenLocal(profile, shell, cols, rows);
        }

        var fresh = forceNewConnection || profile.Advanced.AlwaysNewConnection;
        var (key, conn) = await AcquireAsync(profile, fresh, ct).ConfigureAwait(false);

        var id = Ids.New();
        var persistentName = profile.Advanced.Persistent ? TmuxPersistence.SessionName(profile.Id, slot) : null;
        TerminalSession term;
        try
        {
            term = Create(id, conn, cols, rows, colorPrompt, persistentName);
        }
        catch when (!fresh)
        {
            // Typically the server's MaxSessions limit on a shared connection: use a new one.
            Release(key);
            (key, conn) = await AcquireAsync(profile, true, ct).ConfigureAwait(false);
            term = Create(id, conn, cols, rows, colorPrompt, persistentName);
        }

        _terminalPool[id] = key;
        _terminals[id] = term;
        var kex = conn.KeyExchange;
        return new TerminalInfo(id, profile.Id, profile.Name, profile.Host, conn.GroupAddress, conn.ServerVersion, conn.Cipher,
            kex, conn.HostKeyAlgorithm, kex.StartsWith("mlkem", StringComparison.Ordinal) || kex.StartsWith("sntrup", StringComparison.Ordinal), term.ShellIntegrationActive);
    }

    private TerminalInfo OpenLocal(SessionProfile profile, string shell, int cols, int rows)
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763))
        {
            throw new PlatformNotSupportedException("Local shells need Windows 10 version 1809 or newer.");
        }

        var id = Ids.New();
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        _terminals[id] = new TerminalSession(id, new ConPty(LocalShells.Get(shell).CommandLine, home, cols, rows), _sink);
        return new TerminalInfo(id, profile.Id, profile.Name, profile.Host, profile.Host, "", "", "", "", false, false, Environment.OSVersion.Version.Build);
    }

    private TerminalSession Create(string id, SshConnection conn, int cols, int rows, bool colorPrompt, string? persistentName)
    {
        var mode = conn.Profile.Advanced.ShellIntegration;
        var unix = ShellIntegration.AutoEnabled(conn.ServerVersion);
        var integrate = mode == ShellIntegrationMode.On || (mode == ShellIntegrationMode.Auto && unix);
        return new TerminalSession(id, conn, cols, rows, _sink, integrate, colorPrompt, integrate || unix ? persistentName : null);
    }

    public TerminalSession? Get(string terminalId) => _terminals.GetValueOrDefault(terminalId);

    public IEnumerable<TerminalSession> All => _terminals.Values;

    public void Write(string terminalId, string data)
    {
        if (_terminals.TryGetValue(terminalId, out var t))
        {
            t.Write(data);
        }
    }

    /// <summary>Multi-execution: the same bytes to several terminals, encoded once.</summary>
    public void WriteMany(IEnumerable<string> terminalIds, string data)
    {
        var bytes = System.Text.Encoding.UTF8.GetBytes(data);
        foreach (var id in terminalIds)
        {
            if (_terminals.TryGetValue(id, out var t))
            {
                t.Write(bytes);
            }
        }
    }

    public void Resize(string terminalId, int cols, int rows) => Get(terminalId)?.Resize(cols, rows);

    public void Ack(string terminalId, int chars) => Get(terminalId)?.Ack(chars);

    public void CloseTerminal(string terminalId)
    {
        if (_terminals.TryRemove(terminalId, out var t))
        {
            t.Dispose();
        }
    }

    private void OnTerminalClosed(string terminalId)
    {
        _terminals.TryRemove(terminalId, out _);
        if (_terminalPool.TryRemove(terminalId, out var key))
        {
            Release(key);
        }
    }

    /// <summary>
    /// Starts connecting as soon as you open a session, while the UI is still building the
    /// terminal (about 80 ms saved). The terminal that follows shares this connection; it is held
    /// a few seconds for it and closes on its own if no terminal comes.
    /// </summary>
    public void Prewarm(string profileId)
    {
        var profile = _store.Get(profileId);
        if (profile is null || profile.LocalShell is not null || profile.Advanced.AlwaysNewConnection)
        {
            return;
        }

        Pooled pooled;
        lock (_gate)
        {
            if (_pool.TryGetValue(profile.Id, out var existing) && !existing.Connection.IsFaulted && !existing.Connection.IsCanceled
                && !(existing.Connection.IsCompletedSuccessfully && !existing.Connection.Result.IsConnected))
            {
                return; // already connected or connecting
            }

            pooled = new Pooled { Connection = ConnectAndSetUpAsync(profile, profile.Id), Refs = 1 };
            _pool[profile.Id] = pooled;
        }

        _ = HoldAsync();

        async Task HoldAsync()
        {
            try
            {
                await pooled.Connection.ConfigureAwait(false);
                await Task.Delay(PrewarmHold).ConfigureAwait(false);
            }
            catch
            {
                // The terminal that asked gets the same error from the shared task.
            }
            finally
            {
                Release(profile.Id);
            }
        }
    }

    internal static TimeSpan PrewarmHold { get; set; } = TimeSpan.FromSeconds(10);

    private async Task<(string Key, SshConnection Conn)> AcquireAsync(SessionProfile profile, bool fresh, CancellationToken ct)
    {
        var key = fresh ? profile.Id + "#" + Ids.New() : profile.Id;
        Pooled pooled;
        lock (_gate)
        {
            if (!_pool.TryGetValue(key, out pooled!)
                || pooled.Connection.IsFaulted
                || pooled.Connection.IsCanceled
                || (pooled.Connection.IsCompletedSuccessfully && !pooled.Connection.Result.IsConnected))
            {
                pooled = new Pooled { Connection = ConnectAndSetUpAsync(profile, key) };
                _pool[key] = pooled;
            }

            pooled.Refs++;
        }

        try
        {
            return (key, await pooled.Connection.WaitAsync(ct).ConfigureAwait(false));
        }
        catch
        {
            Release(key);
            throw;
        }
    }

    private async Task<SshConnection> ConnectAndSetUpAsync(SessionProfile profile, string key)
    {
        var conn = await _connector.ConnectAsync(profile, CancellationToken.None).ConfigureAwait(false);
        conn.Lost += ex => OnConnectionLost(key, conn, ex);

        foreach (var t in profile.Tunnels.Where(t => t.AutoStart))
        {
            conn.Tunnels.Start(t);
        }

        if (profile.X11.Enabled)
        {
            conn.Tunnels.StartX11(profile.X11);
        }

        return conn;
    }

    private void OnConnectionLost(string key, SshConnection conn, Exception ex)
    {
        lock (_gate)
        {
            if (_pool.TryGetValue(key, out var p) && p.Connection.IsCompletedSuccessfully && p.Connection.Result == conn)
            {
                _pool.Remove(key);
            }
        }

        foreach (var t in _terminals.Values.Where(t => t.Uses(conn)).ToList())
        {
            t.Abort("Connection lost: " + ex.Message);
        }

        ConnectionLost?.Invoke(conn.Profile.Id, ex);
        conn.Dispose();
    }

    private void Release(string key)
    {
        SshConnection? toClose = null;
        lock (_gate)
        {
            if (_pool.TryGetValue(key, out var p) && --p.Refs <= 0)
            {
                _pool.Remove(key);
                if (p.Connection.IsCompletedSuccessfully)
                {
                    toClose = p.Connection.Result;
                }
                else
                {
                    p.Connection.ContinueWith(t =>
                    {
                        if (t.IsCompletedSuccessfully)
                        {
                            t.Result.Dispose();
                        }
                    }, TaskScheduler.Default);
                }
            }
        }

        toClose?.Dispose();
    }

    public void Dispose()
    {
        foreach (var t in _terminals.Values.ToList())
        {
            t.Dispose();
        }

        List<Pooled> all;
        lock (_gate)
        {
            all = _pool.Values.ToList();
            _pool.Clear();
        }

        foreach (var p in all.Where(p => p.Connection.IsCompletedSuccessfully))
        {
            p.Connection.Result.Dispose();
        }
    }

    /// <summary>Lets the manager learn about closes before the app's sink does.</summary>
    private sealed class SinkWrapper(ITerminalSink inner, SessionManager owner) : ITerminalSink
    {
        public void Output(string terminalId, string text) => inner.Output(terminalId, text);

        public void CwdChanged(string terminalId, string cwd) => inner.CwdChanged(terminalId, cwd);

        public void Closed(string terminalId, string reason)
        {
            owner.OnTerminalClosed(terminalId);
            inner.Closed(terminalId, reason);
        }
    }
}
