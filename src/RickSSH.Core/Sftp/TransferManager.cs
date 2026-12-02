using System.Collections.Concurrent;
using System.Diagnostics;
using Renci.SshNet;
using Renci.SshNet.Common;
using Renci.SshNet.Sftp;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Sftp;

public sealed record RemoteEntry(string Name, string Path, bool IsDirectory, bool IsLink, long Size, DateTime Modified, string Permissions);

public enum TransferDirection
{
    Upload,
    Download,
}

public sealed record TransferProgress(
    string Id,
    TransferDirection Direction,
    string Label,
    long BytesDone,
    long BytesTotal,
    int FilesDone,
    int FilesTotal,
    string State,
    string? Error,
    double BytesPerSecond,
    string Destination);

public static class SftpOps
{
    public static async Task<(string Path, List<RemoteEntry> Entries)> ListAsync(SftpClient sftp, string? path, CancellationToken ct)
    {
        var dir = string.IsNullOrWhiteSpace(path) || path == "~" ? sftp.WorkingDirectory : path;
        var list = new List<RemoteEntry>();
        await foreach (var f in sftp.ListDirectoryAsync(dir, ct).ConfigureAwait(false))
        {
            if (f.Name is "." or "..")
            {
                continue;
            }

            list.Add(ToEntry(f));
        }

        list.Sort((a, b) => a.IsDirectory != b.IsDirectory
            ? (a.IsDirectory ? -1 : 1)
            : string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        return (dir, list);
    }

    public static async Task MkdirsAsync(SftpClient sftp, string path, CancellationToken ct)
    {
        if (await sftp.ExistsAsync(path, ct).ConfigureAwait(false))
        {
            return;
        }

        var parent = RemotePath.Parent(path);
        if (parent != path)
        {
            await MkdirsAsync(sftp, parent, ct).ConfigureAwait(false);
        }

        try
        {
            await sftp.CreateDirectoryAsync(path, ct).ConfigureAwait(false);
        }
        catch (SshException)
        {
            // Fine if a parallel transfer created it meanwhile; otherwise rethrow.
            if (!await sftp.ExistsAsync(path, ct).ConfigureAwait(false))
            {
                throw;
            }
        }
    }

    public static async Task DeleteRecursiveAsync(SftpClient sftp, string path, CancellationToken ct)
    {
        var attrs = await sftp.GetAttributesAsync(path, ct).ConfigureAwait(false);
        if (!attrs.IsDirectory || attrs.IsSymbolicLink)
        {
            await sftp.DeleteFileAsync(path, ct).ConfigureAwait(false);
            return;
        }

        await foreach (var f in sftp.ListDirectoryAsync(path, ct).ConfigureAwait(false))
        {
            if (f.Name is "." or "..")
            {
                continue;
            }

            await DeleteRecursiveAsync(sftp, f.FullName, ct).ConfigureAwait(false);
        }

        await sftp.DeleteDirectoryAsync(path, ct).ConfigureAwait(false);
    }

    private static RemoteEntry ToEntry(ISftpFile f) =>
        new(f.Name, f.FullName, f.IsDirectory, f.IsSymbolicLink, f.Length, f.LastWriteTime, Permissions(f));

    private static string Permissions(ISftpFile f)
    {
        Span<char> c = stackalloc char[10];
        c[0] = f.IsDirectory ? 'd' : f.IsSymbolicLink ? 'l' : '-';
        c[1] = f.OwnerCanRead ? 'r' : '-';
        c[2] = f.OwnerCanWrite ? 'w' : '-';
        c[3] = f.OwnerCanExecute ? 'x' : '-';
        c[4] = f.GroupCanRead ? 'r' : '-';
        c[5] = f.GroupCanWrite ? 'w' : '-';
        c[6] = f.GroupCanExecute ? 'x' : '-';
        c[7] = f.OthersCanRead ? 'r' : '-';
        c[8] = f.OthersCanWrite ? 'w' : '-';
        c[9] = f.OthersCanExecute ? 'x' : '-';
        return new string(c);
    }
}

/// <summary>
/// File transfers over the connection's pre-warmed SFTP channel. Each file streams through
/// SSH.NET's pipelined upload/download; several files run in parallel so folders of small
/// files are not bound by per-file round trips.
/// </summary>
public sealed class TransferManager
{
    private const int Parallel = 4;
    private const int DiskBuffer = 1 << 20;
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _running = new();

    public event Action<TransferProgress>? Progress;

    public void Cancel(string id)
    {
        if (_running.TryGetValue(id, out var cts))
        {
            cts.Cancel();
        }
    }

    /// <summary>Uploads local files and folders into <paramref name="remoteDir"/>.</summary>
    public string Upload(SshConnection conn, IReadOnlyList<string> localPaths, string remoteDir, Action<string>? onDone = null)
    {
        var id = Profiles.Ids.New();
        var label = localPaths.Count == 1 ? Path.GetFileName(localPaths[0].TrimEnd('\\', '/')) : $"{localPaths.Count} items";
        Run(id, TransferDirection.Upload, label, remoteDir, async (report, ct) =>
        {
            var sftp = await conn.GetSftpAsync().ConfigureAwait(false);
            var jobs = new List<(string Local, string Remote, long Size)>();
            var dirs = new List<string>();
            foreach (var local in localPaths)
            {
                var name = Path.GetFileName(local.TrimEnd('\\', '/'));
                if (Directory.Exists(local))
                {
                    var root = RemotePath.Combine(remoteDir, name);
                    dirs.Add(root);
                    foreach (var d in Directory.EnumerateDirectories(local, "*", SearchOption.AllDirectories))
                    {
                        dirs.Add(RemotePath.Combine(root, Path.GetRelativePath(local, d).Replace('\\', '/')));
                    }

                    foreach (var f in Directory.EnumerateFiles(local, "*", SearchOption.AllDirectories))
                    {
                        jobs.Add((f, RemotePath.Combine(root, Path.GetRelativePath(local, f).Replace('\\', '/')), new FileInfo(f).Length));
                    }
                }
                else if (File.Exists(local))
                {
                    jobs.Add((local, RemotePath.Combine(remoteDir, name), new FileInfo(local).Length));
                }
            }

            report.Start(jobs.Sum(j => j.Size), jobs.Count);
            foreach (var d in dirs)
            {
                await SftpOps.MkdirsAsync(sftp, d, ct).ConfigureAwait(false);
            }

            await System.Threading.Tasks.Parallel.ForEachAsync(jobs, new ParallelOptions { MaxDegreeOfParallelism = Parallel, CancellationToken = ct }, async (job, ct2) =>
            {
                long last = 0;
                await using var fs = new FileStream(job.Local, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, DiskBuffer, FileOptions.Asynchronous | FileOptions.SequentialScan);
                await sftp.UploadFileAsync(fs, job.Remote, true, new Inline<UploadFileProgressReport>(r =>
                {
                    var now = (long)r.TotalBytesUploaded;
                    report.Add(now - Interlocked.Exchange(ref last, now));
                }), ct2).ConfigureAwait(false);
                report.Add(job.Size - Interlocked.Exchange(ref last, job.Size));
                report.FileDone();
            }).ConfigureAwait(false);
        }, onDone);
        return id;
    }

    /// <summary>Downloads remote files and folders into <paramref name="localDir"/>.</summary>
    public string Download(SshConnection conn, IReadOnlyList<string> remotePaths, string localDir, Action<string>? onDone = null)
    {
        var id = Profiles.Ids.New();
        var label = remotePaths.Count == 1 ? RemotePath.Name(remotePaths[0]) : $"{remotePaths.Count} items";
        Run(id, TransferDirection.Download, label, localDir, async (report, ct) =>
        {
            var sftp = await conn.GetSftpAsync().ConfigureAwait(false);
            var jobs = new List<(string Remote, string Local, long Size)>();
            foreach (var remote in remotePaths)
            {
                await Collect(sftp, remote, Path.Combine(localDir, RemotePath.Name(remote)), jobs, ct).ConfigureAwait(false);
            }

            report.Start(jobs.Sum(j => j.Size), jobs.Count);
            await System.Threading.Tasks.Parallel.ForEachAsync(jobs, new ParallelOptions { MaxDegreeOfParallelism = Parallel, CancellationToken = ct }, async (job, ct2) =>
            {
                long last = 0;
                Directory.CreateDirectory(Path.GetDirectoryName(job.Local)!);
                await using var fs = new FileStream(job.Local, FileMode.Create, FileAccess.Write, FileShare.None, DiskBuffer, FileOptions.Asynchronous);
                await sftp.DownloadFileAsync(job.Remote, fs, new Inline<DownloadFileProgressReport>(r =>
                {
                    var now = (long)r.TotalBytesDownloaded;
                    report.Add(now - Interlocked.Exchange(ref last, now));
                }), ct2).ConfigureAwait(false);
                report.Add(job.Size - Interlocked.Exchange(ref last, job.Size));
                report.FileDone();
            }).ConfigureAwait(false);
        }, onDone);
        return id;
    }

    private static async Task Collect(SftpClient sftp, string remote, string local, List<(string, string, long)> jobs, CancellationToken ct)
    {
        var attrs = await sftp.GetAttributesAsync(remote, ct).ConfigureAwait(false);
        if (!attrs.IsDirectory)
        {
            jobs.Add((remote, local, attrs.Size));
            return;
        }

        Directory.CreateDirectory(local);
        await foreach (var f in sftp.ListDirectoryAsync(remote, ct).ConfigureAwait(false))
        {
            if (f.Name is "." or "..")
            {
                continue;
            }

            await Collect(sftp, f.FullName, Path.Combine(local, SafeLocalName(f.Name)), jobs, ct).ConfigureAwait(false);
        }
    }

    /// <summary>Remote names may contain characters Windows forbids.</summary>
    internal static string SafeLocalName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var chars = name.Select(c => invalid.Contains(c) || c is ':' or '*' or '?' or '"' or '<' or '>' or '|' ? '_' : c).ToArray();
        return new string(chars);
    }

    private void Run(string id, TransferDirection dir, string label, string destination, Func<Reporter, CancellationToken, Task> body, Action<string>? onDone)
    {
        var cts = new CancellationTokenSource();
        _running[id] = cts;
        var reporter = new Reporter(this, id, dir, label, destination);
        _ = Task.Run(async () =>
        {
            try
            {
                await body(reporter, cts.Token).ConfigureAwait(false);
                reporter.Finish("done", null);
                onDone?.Invoke(id);
            }
            catch (OperationCanceledException)
            {
                reporter.Finish("cancelled", null);
            }
            catch (Exception ex)
            {
                reporter.Finish("failed", ex.Message);
            }
            finally
            {
                _running.TryRemove(id, out _);
                cts.Dispose();
            }
        });
    }

    private sealed class Reporter(TransferManager owner, string id, TransferDirection dir, string label, string destination)
    {
        private readonly Stopwatch _clock = Stopwatch.StartNew();
        private long _done;
        private long _total;
        private int _filesDone;
        private int _filesTotal;
        private long _lastEmit;

        public void Start(long totalBytes, int files)
        {
            _total = totalBytes;
            _filesTotal = files;
            Emit("running", null, force: true);
        }

        public void Add(long bytes)
        {
            if (bytes == 0)
            {
                return;
            }

            Interlocked.Add(ref _done, bytes);
            Emit("running", null, force: false);
        }

        public void FileDone() => Interlocked.Increment(ref _filesDone);

        public void Finish(string state, string? error) => Emit(state, error, force: true);

        private void Emit(string state, string? error, bool force)
        {
            var now = _clock.ElapsedMilliseconds;
            var last = Interlocked.Read(ref _lastEmit);
            if (!force && (now - last < 100 || Interlocked.CompareExchange(ref _lastEmit, now, last) != last))
            {
                return;
            }

            Interlocked.Exchange(ref _lastEmit, now);
            var done = Interlocked.Read(ref _done);
            var bps = now > 0 ? done * 1000.0 / now : 0;
            owner.Progress?.Invoke(new TransferProgress(id, dir, label, done, _total, _filesDone, _filesTotal, state, error, bps, destination));
        }
    }

    /// <summary>IProgress that reports inline (Progress&lt;T&gt; would post to a sync context).</summary>
    private sealed class Inline<T>(Action<T> report) : IProgress<T>
    {
        public void Report(T value) => report(value);
    }
}
