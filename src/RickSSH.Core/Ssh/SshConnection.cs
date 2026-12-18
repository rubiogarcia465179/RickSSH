using Renci.SshNet;
using RickSSH.Core.Forwarding;
using RickSSH.Core.Profiles;

namespace RickSSH.Core.Ssh;

/// <summary>
/// One authenticated SSH transport. Terminal tabs for the same profile share it (each tab is
/// just another channel), so a second tab opens in one round trip with no new handshake.
/// </summary>
public sealed class SshConnection : IDisposable
{
    private readonly Func<SftpClient> _sftpFactory;
    private readonly SshConnection? _jump;
    private readonly object _sftpGate = new();
    private Task<SftpClient>? _sftp;
    private int _disposed;

    internal SshConnection(SessionProfile profile, SshClient client, Func<SftpClient> sftpFactory, string groupAddress, SshConnection? jump)
    {
        Profile = profile;
        Client = client;
        _sftpFactory = sftpFactory;
        _jump = jump;
        GroupAddress = groupAddress;
        Tunnels = new TunnelManager(client);
        client.ErrorOccurred += (_, e) => Lost?.Invoke(e.Exception);
    }

    public SessionProfile Profile { get; }

    public SshClient Client { get; }

    /// <summary>The IP the session reached (or the target name when behind a jump host). Split view groups by it.</summary>
    public string GroupAddress { get; }

    public string ServerVersion => Client.ConnectionInfo.ServerVersion ?? "";

    public string Cipher => Client.ConnectionInfo.CurrentClientEncryption ?? "";

    public string KeyExchange => Client.ConnectionInfo.CurrentKeyExchangeAlgorithm ?? "";

    public string HostKeyAlgorithm => Client.ConnectionInfo.CurrentHostKeyAlgorithm ?? "";

    public TunnelManager Tunnels { get; }

    public bool IsConnected => Volatile.Read(ref _disposed) == 0 && Client.IsConnected;

    /// <summary>Raised from an SSH.NET thread when the transport fails.</summary>
    public event Action<Exception>? Lost;

    /// <summary>
    /// The SFTP channel for this host. It runs on its own connection (SSH.NET has no public API to
    /// put SFTP on an existing transport) and is opened in the background right after login, so
    /// the first drag-and-drop does not wait for a handshake.
    /// </summary>
    public Task<SftpClient> GetSftpAsync()
    {
        lock (_sftpGate)
        {
            if (_sftp is { IsCompletedSuccessfully: true } && !_sftp.Result.IsConnected)
            {
                _sftp.Result.Dispose();
                _sftp = null;
            }

            if (_sftp is null || _sftp.IsFaulted || _sftp.IsCanceled)
            {
                _sftp = Task.Run(async () =>
                {
                    var sftp = _sftpFactory();
                    try
                    {
                        await sftp.ConnectAsync(CancellationToken.None).ConfigureAwait(false);
                        return sftp;
                    }
                    catch
                    {
                        sftp.Dispose();
                        throw;
                    }
                });
            }

            return _sftp;
        }
    }

    private Task<bool>? _hasTar;

    /// <summary>
    /// Whether the server has a POSIX shell with <c>tar</c> (asked once per connection, on the
    /// first upload). Folders then go up as one tar stream instead of one SFTP request per file.
    /// </summary>
    public Task<bool> HasTarAsync()
    {
        lock (_sftpGate)
        {
            return _hasTar ??= Task.Run(async () =>
            {
                try
                {
                    var (code, output) = await RunAsync("command -v tar >/dev/null 2>&1 && echo rickssh-tar-ok").ConfigureAwait(false);
                    return code == 0 && output.Contains("rickssh-tar-ok", StringComparison.Ordinal);
                }
                catch (Exception)
                {
                    return false;
                }
            });
        }
    }

    /// <summary>
    /// The server refused the SFTP subsystem (routers such as Junos, locked-down servers): file
    /// operations then go over plain shell commands instead (<see cref="Sftp.RemoteFs"/>).
    /// </summary>
    public bool NoSftp { get; set; }

    /// <summary>Like <see cref="RunAsync"/>, with standard output and error apart.</summary>
    public async Task<(int ExitCode, string Output, string Error)> RunSplitAsync(string command, CancellationToken ct = default)
    {
        using var cmd = Client.CreateCommand(command);
        await cmd.ExecuteAsync(ct).ConfigureAwait(false);
        return (cmd.ExitStatus ?? -1, cmd.Result, cmd.Error);
    }

    /// <summary>Runs a one-off command on its own exec channel (not in the user's shell).</summary>
    public async Task<(int ExitCode, string Output)> RunAsync(string command, CancellationToken ct = default)
    {
        using var cmd = Client.CreateCommand(command);
        await cmd.ExecuteAsync(ct).ConfigureAwait(false);
        return (cmd.ExitStatus ?? -1, cmd.Result + cmd.Error);
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        Tunnels.StopAll();
        Task<SftpClient>? sftp;
        lock (_sftpGate)
        {
            sftp = _sftp;
        }

        if (sftp is { IsCompletedSuccessfully: true })
        {
            sftp.Result.Dispose();
        }

        try
        {
            Client.Disconnect();
        }
        catch
        {
            // Already gone.
        }

        Client.Dispose();
        _jump?.Dispose();
    }
}
