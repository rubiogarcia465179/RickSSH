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

    /// <summary>Creates one folder whose parent exists; fine if it is already there.</summary>
    public static async Task MkdirAsync(SftpClient sftp, string path, CancellationToken ct)
    {
        try
        {
            await sftp.CreateDirectoryAsync(path, ct).ConfigureAwait(false);
        }
        catch (SshException)
        {
            var attrs = await sftp.GetAttributesAsync(path, ct).ConfigureAwait(false);
            if (!attrs.IsDirectory)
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
public sealed partial class TransferManager
{
    private const int Parallel = 8;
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

    /// <summary>Files larger than this go by SFTP (pipelined, on its own connection) beside the tar stream.</summary>
    internal const long BigFile = 8L << 20;

    /// <summary>Benchmarks only: force "sftp" or "tar" for downloads, and the size limit for the upload tar stream.</summary>
    internal static string? DownloadVia;
    internal static long UploadTarLimit = BigFile;
    internal static bool UseWslTar = true;

    /// <summary>
    /// Uploads local files and folders into <paramref name="remoteDir"/>. Starts at once: files are
    /// sent while the folder is still being read. On servers with a POSIX shell and tar, small files
    /// and folders go as one tar stream (no round trip per file) while big files go by SFTP at the
    /// same time, on a second connection: each path does what it is fastest at. Other servers get
    /// parallel SFTP for everything. Cancelling removes the files that were half written.
    /// </summary>
    /// <param name="exclude">Folders to leave out (full local paths), e.g. node_modules (<see cref="HeavyFolders"/>).</param>
    public string Upload(SshConnection conn, IReadOnlyList<string> localPaths, string remoteDir, Action<string>? onDone = null, IReadOnlyCollection<string>? exclude = null)
    {
        var id = Profiles.Ids.New();
        var label = localPaths.Count == 1 ? Path.GetFileName(localPaths[0].TrimEnd('\\', '/')) : $"{localPaths.Count} items";
        var skipDirs = exclude is { Count: > 0 } ? new HashSet<string>(exclude.Select(p => p.TrimEnd('\\', '/')), StringComparer.OrdinalIgnoreCase) : null;
        Run(id, TransferDirection.Upload, label, remoteDir, async (report, ct) =>
        {
            report.Begin();
            // From a WSL folder: WSL's tar packs it (Windows reading WSL files one by one is slow).
            if (UseWslTar && WslTarUpload.Plan(localPaths) is { } plan && await conn.HasTarAsync().ConfigureAwait(false))
            {
                var rel = skipDirs?.Select(p => WslTarUpload.Relative(plan, p)).OfType<string>().ToList() ?? [];
                await WslTarUpload.RunAsync(conn, plan, rel, remoteDir, report.Start, report.Add, report.FileDone, report.Skip, ct).ConfigureAwait(false);
                return;
            }

            // Sizes for the progress bar, counted while the upload already runs.
            var scan = Task.Run(() =>
            {
                long bytes = 0;
                var files = 0;
                foreach (var item in LocalTree.Walk(localPaths, exclude: skipDirs))
                {
                    if (!item.IsDirectory)
                    {
                        bytes += item.Size;
                        files++;
                    }
                }

                report.Start(bytes, files);
            }, ct);
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var sftpFiles = System.Threading.Channels.Channel.CreateUnbounded<LocalTree.Item>();
            var tar = await conn.HasTarAsync().ConfigureAwait(false);
            var producer = tar
                ? TarUpload.RunAsync(conn, localPaths, remoteDir, report.Add, report.FileDone, item => sftpFiles.Writer.TryWrite(item), report.Skip, stop.Token, UploadTarLimit, skipDirs)
                : WalkForSftpAsync(conn, localPaths, remoteDir, sftpFiles.Writer, report.Skip, skipDirs, stop.Token);
            var consumer = SftpFilesAsync(conn, sftpFiles.Reader, remoteDir, tar, report, stop.Token);
            // Whichever fails first stops the other.
            _ = producer.ContinueWith(t =>
            {
                sftpFiles.Writer.TryComplete();
                StopUnlessDone(t, stop);
            }, TaskScheduler.Default);
            _ = consumer.ContinueWith(t => StopUnlessDone(t, stop), TaskScheduler.Default);
            try
            {
                await Task.WhenAll(producer, consumer).ConfigureAwait(false);
            }
            catch (Exception) when (!ct.IsCancellationRequested)
            {
                var real = new[] { producer, consumer }.Where(t => t.IsFaulted).SelectMany(t => t.Exception!.InnerExceptions)
                    .FirstOrDefault(e => e is not OperationCanceledException);
                if (real is not null)
                {
                    System.Runtime.ExceptionServices.ExceptionDispatchInfo.Throw(real);
                }

                throw;
            }
            finally
            {
                await scan.ContinueWith(_ => { }, TaskScheduler.Default).ConfigureAwait(false);
            }
        }, onDone);
        return id;
    }

    private static void StopUnlessDone(Task task, CancellationTokenSource stop)
    {
        if (task.IsCompletedSuccessfully)
        {
            return;
        }

        try
        {
            stop.Cancel();
        }
        catch (ObjectDisposedException)
        {
            // The upload has already ended.
        }
    }

    /// <summary>Without tar: folders are created as they are reached (parents first), every file goes to SFTP.</summary>
    private static async Task WalkForSftpAsync(SshConnection conn, IReadOnlyList<string> localPaths, string remoteDir, System.Threading.Channels.ChannelWriter<LocalTree.Item> files, Action<string, string> skip, IReadOnlySet<string>? exclude, CancellationToken ct)
    {
        var sftp = await RemoteFs.TrySftpAsync(conn).ConfigureAwait(false)
            ?? throw new IOException("This server offers neither SFTP nor tar, so files can't be sent to it.");
        await SftpOps.MkdirsAsync(sftp, remoteDir, ct).ConfigureAwait(false);
        foreach (var item in LocalTree.Walk(localPaths, skip, exclude))
        {
            ct.ThrowIfCancellationRequested();
            if (item.Link is not null)
            {
                skip(item.Relative, "a link (this server has no tar to recreate it)");
            }
            else if (item.IsDirectory)
            {
                await SftpOps.MkdirAsync(sftp, RemotePath.Combine(remoteDir, item.Relative), ct).ConfigureAwait(false);
            }
            else
            {
                await files.WriteAsync(item, ct).ConfigureAwait(false);
            }
        }
    }

    /// <summary>
    /// Sends files by SFTP, <see cref="Parallel"/> at a time. Beside a tar stream their folders may
    /// not exist yet (<paramref name="makeParents"/>): created first, tar does not mind.
    /// </summary>
    private static async Task SftpFilesAsync(SshConnection conn, System.Threading.Channels.ChannelReader<LocalTree.Item> files, string remoteDir, bool makeParents, Reporter report, CancellationToken ct)
    {
        // Opened only when the first file arrives: a folder of small files never needs it.
        if (!await files.WaitToReadAsync(ct).ConfigureAwait(false))
        {
            return;
        }

        var sftp = await RemoteFs.TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is null)
        {
            // SFTP is switched off (Junos routers): the big files go by tar too, one stream each.
            if (!makeParents)
            {
                throw new IOException("This server offers neither SFTP nor tar, so files can't be sent to it.");
            }

            await foreach (var job in files.ReadAllAsync(ct).ConfigureAwait(false))
            {
                var target = RemotePath.Parent(RemotePath.Combine(remoteDir, job.Relative));
                await TarUpload.RunAsync(conn, [job.Local], target, report.Add, report.FileDone, _ => { }, report.Skip, ct, long.MaxValue).ConfigureAwait(false);
            }

            return;
        }

        var inFlight = new ConcurrentDictionary<string, byte>();
        var made = new ConcurrentDictionary<string, Task>();
        try
        {
            await System.Threading.Tasks.Parallel.ForEachAsync(files.ReadAllAsync(ct), new ParallelOptions { MaxDegreeOfParallelism = Parallel, CancellationToken = ct }, async (job, ct2) =>
            {
                long last = 0;
                var remote = RemotePath.Combine(remoteDir, job.Relative);
                if (makeParents)
                {
                    var parentDir = RemotePath.Parent(remote);
                    await made.GetOrAdd(parentDir, d => SftpOps.MkdirsAsync(sftp, d, ct2)).ConfigureAwait(false);
                }

                FileStream fs;
                try
                {
                    fs = new FileStream(job.Local, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, DiskBuffer, FileOptions.Asynchronous | FileOptions.SequentialScan);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    report.Skip(job.Relative, ex.Message);
                    return;
                }

                await using var _fs = fs;
                inFlight[remote] = 0;
                // On the thread pool: after an SFTP reply (the folder above) this code runs on SSH.NET's
                // receive thread, and an upload started there blocks the replies it waits for.
                await Task.Run(() => sftp.UploadFileAsync(fs, remote, true, new Inline<UploadFileProgressReport>(r =>
                {
                    var now = (long)r.TotalBytesUploaded;
                    report.Add(now - Interlocked.Exchange(ref last, now));
                }), ct2), ct2).ConfigureAwait(false);
                inFlight.TryRemove(remote, out _);
                report.Add(job.Size - Interlocked.Exchange(ref last, job.Size));
                report.FileDone();
            }).ConfigureAwait(false);
        }
        catch (Exception) when (!inFlight.IsEmpty)
        {
            // Stopped (cancelled, or the other half failed): half-written files would look complete in a listing.
            foreach (var remote in inFlight.Keys)
            {
                try
                {
                    await sftp.DeleteFileAsync(remote, CancellationToken.None).ConfigureAwait(false);
                }
                catch (Exception)
                {
                    // Not created yet, or already gone.
                }
            }

            throw;
        }
    }

    /// <summary>Downloads remote files and folders into <paramref name="localDir"/>.</summary>
    public string Download(SshConnection conn, IReadOnlyList<string> remotePaths, string localDir, Action<string>? onDone = null)
    {
        var id = Profiles.Ids.New();
        var label = remotePaths.Count == 1 ? RemotePath.Name(remotePaths[0]) : $"{remotePaths.Count} items";
        Run(id, TransferDirection.Download, label, localDir, async (report, ct) =>
        {
            var sftp = DownloadVia == "tar" ? null : await RemoteFs.TrySftpAsync(conn).ConfigureAwait(false);
            // Folders and several items come as one tar stream: by SFTP every file costs round trips
            // (measured: 2 000 small files over Wi-Fi 37 s by SFTP, 1 s by tar). One file stays on
            // SFTP: as fast or faster (pipelined), and it needs no shell.
            if (sftp is not null && DownloadVia != "sftp" && await conn.HasTarAsync().ConfigureAwait(false)
                && (remotePaths.Count > 1 || (await sftp.GetAttributesAsync(remotePaths[0], ct).ConfigureAwait(false)).IsDirectory))
            {
                sftp = null;
            }

            if (sftp is null)
            {
                await TarDownloadAsync(conn, remotePaths, localDir, report, ct).ConfigureAwait(false);
                return;
            }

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
                // Off SSH.NET's receive thread before telling anyone: a listener that waits on SSH there would block it.
                await Task.Yield();
                reporter.Finish("done", reporter.SkippedSummary());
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
        private bool _finished;
        private readonly ConcurrentQueue<(string Name, string Why)> _skipped = new();

        /// <summary>Shows the transfer at once, before its size is known.</summary>
        public void Begin() => Emit("running", null, force: true);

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

        /// <summary>A file left out (could not be read); the transfer goes on and lists these at the end.</summary>
        public void Skip(string name, string why) => _skipped.Enqueue((name, why));

        /// <summary>"2 items left out: a (why), b (why)", or null when nothing was.</summary>
        public string? SkippedSummary()
        {
            var all = _skipped.ToArray();
            if (all.Length == 0)
            {
                return null;
            }

            var shown = string.Join(", ", all.Take(5).Select(s => $"{s.Name} ({s.Why.TrimEnd('.')})"));
            return $"{all.Length} item{(all.Length == 1 ? "" : "s")} left out: {shown}{(all.Length > 5 ? ", …" : "")}";
        }

        public void Finish(string state, string? error)
        {
            Volatile.Write(ref _finished, true);
            Emit(state, error, force: true);
        }

        private void Emit(string state, string? error, bool force)
        {
            // A late progress report (another thread) must not bring a finished transfer back to "running".
            if (!force && Volatile.Read(ref _finished))
            {
                return;
            }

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
