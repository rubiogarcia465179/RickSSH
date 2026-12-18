using System.Collections.Concurrent;
using System.Security.Cryptography;
using RickSSH.Core.Sftp;
using RickSSH.Core.Ssh;

namespace RickSSH.Host;

/// <summary>
/// Double-click a file in the files panel to edit it on this PC: it is copied to a temp folder,
/// opened in VS Code, and every save is written back to the server (SFTP, or plain shell commands
/// on devices without SFTP such as Junos routers). Nothing is installed on the server.
/// </summary>
public sealed class RemoteEditor(string tempDir, Action<string, string> toast) : IDisposable
{
    public const long MaxBytes = 20L << 20;

    private readonly ConcurrentDictionary<string, Session> _open = new();
    private readonly Action<string, string> _toast = toast;

    /// <summary>Downloads the file and returns its local copy, watched for saves.</summary>
    public async Task<string> OpenAsync(SshConnection conn, string remotePath)
    {
        var key = $"{conn.GroupAddress}:{conn.Profile.Port}:{conn.Profile.Username}:{remotePath}";
        // A device that never answers must not leave the double-click waiting forever.
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var data = await RemoteFs.ReadFileAsync(conn, remotePath, MaxBytes, timeout.Token).ConfigureAwait(false);
        var session = _open.GetOrAdd(key, _ =>
        {
            var dir = Path.Combine(tempDir, "edit", Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(key)))[..12]);
            Directory.CreateDirectory(dir);
            return new Session(this, Path.Combine(dir, TransferManagerNames.Safe(RemotePath.Name(remotePath))), remotePath);
        });
        await session.ResetAsync(conn, data).ConfigureAwait(false);
        return session.LocalPath;
    }

    public void Dispose()
    {
        foreach (var s in _open.Values)
        {
            s.Dispose();
        }

        _open.Clear();
    }

    private sealed class Session : IDisposable
    {
        private readonly RemoteEditor _owner;
        private readonly string _remotePath;
        private readonly FileSystemWatcher _watcher;
        private readonly SemaphoreSlim _gate = new(1, 1);
        private readonly Timer _debounce;
        private SshConnection? _conn;
        private byte[] _lastHash = [];

        public Session(RemoteEditor owner, string localPath, string remotePath)
        {
            _owner = owner;
            LocalPath = localPath;
            _remotePath = remotePath;
            _debounce = new Timer(_ => _ = SaveAsync(), null, Timeout.Infinite, Timeout.Infinite);
            // Editors save in different ways (write in place, or write a temp file and rename it):
            // any change to this name counts.
            _watcher = new FileSystemWatcher(Path.GetDirectoryName(localPath)!, Path.GetFileName(localPath))
            {
                NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.FileName,
            };
            _watcher.Changed += (_, _) => Poke();
            _watcher.Created += (_, _) => Poke();
            _watcher.Renamed += (_, _) => Poke();
        }

        public string LocalPath { get; }

        /// <summary>Fresh contents from the server (a second double-click re-reads it).</summary>
        public async Task ResetAsync(SshConnection conn, byte[] data)
        {
            await _gate.WaitAsync().ConfigureAwait(false);
            try
            {
                _conn = conn;
                _watcher.EnableRaisingEvents = false;
                await File.WriteAllBytesAsync(LocalPath, data).ConfigureAwait(false);
                _lastHash = SHA256.HashData(data);
                _watcher.EnableRaisingEvents = true;
            }
            finally
            {
                _gate.Release();
            }
        }

        private void Poke() => _debounce.Change(300, Timeout.Infinite);

        private async Task SaveAsync()
        {
            await _gate.WaitAsync().ConfigureAwait(false);
            var name = Path.GetFileName(LocalPath);
            try
            {
                var data = await ReadWhenFreeAsync().ConfigureAwait(false);
                if (data is null)
                {
                    return;
                }

                var hash = SHA256.HashData(data);
                if (hash.AsSpan().SequenceEqual(_lastHash) || _conn is null)
                {
                    return; // touched but not changed
                }

                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
                await RemoteFs.WriteFileAsync(_conn, _remotePath, data, timeout.Token).ConfigureAwait(false);
                _lastHash = hash;
                _owner._toast("success", $"Saved {name} to {_remotePath}");
            }
            catch (Exception ex)
            {
                // The local copy keeps the edit: saving again retries.
                _owner._toast("error", $"{name} was NOT saved on the server: {ex.Message} Save again to retry.");
            }
            finally
            {
                _gate.Release();
            }
        }

        /// <summary>The editor may still hold the file for a moment after saving.</summary>
        private async Task<byte[]?> ReadWhenFreeAsync()
        {
            for (var i = 0; i < 20; i++)
            {
                try
                {
                    return File.Exists(LocalPath) ? await File.ReadAllBytesAsync(LocalPath).ConfigureAwait(false) : null;
                }
                catch (IOException)
                {
                    await Task.Delay(100).ConfigureAwait(false);
                }
            }

            return null;
        }

        public void Dispose()
        {
            _watcher.Dispose();
            _debounce.Dispose();
        }
    }
}

/// <summary>Remote names may contain characters Windows forbids.</summary>
internal static class TransferManagerNames
{
    public static string Safe(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var safe = new string(name.Select(c => invalid.Contains(c) || c is ':' or '*' or '?' or '"' or '<' or '>' or '|' ? '_' : c).ToArray());
        return safe.Trim().Length == 0 ? "file" : safe;
    }
}
