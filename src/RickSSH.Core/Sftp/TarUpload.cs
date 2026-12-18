using System.Formats.Tar;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Sftp;

/// <summary>Reads local files and folders for an upload, one item at a time (nothing is collected first).</summary>
internal static class LocalTree
{
    /// <param name="Relative">Path below the target folder, with '/' ("project/src/a.ts").</param>
    /// <param name="Link">Set for a symbolic link that is sent as a link: its target, relative, with '/'.</param>
    public readonly record struct Item(string Local, string Relative, bool IsDirectory, long Size, DateTime ModifiedUtc, string? Link = null);

    /// <summary>
    /// Each folder, then its files, then its subfolders. Links whose target is relative
    /// (node_modules/.bin/vite -> ../vite/bin/vite.js) are sent as links, also the Linux links of a
    /// WSL folder, which Windows itself can't read. Other links to folders (and Windows junctions)
    /// are not followed: they can loop. Other links to files are uploaded as files.
    /// A folder that can't be listed is reported to <paramref name="skip"/> and left out.
    /// </summary>
    /// <param name="exclude">Folders left out (full local paths), e.g. node_modules the user chose to skip.</param>
    public static IEnumerable<Item> Walk(IReadOnlyList<string> roots, Action<string, string>? skip = null, IReadOnlySet<string>? exclude = null)
    {
        foreach (var root in roots)
        {
            var trimmed = root.TrimEnd('\\', '/');
            var name = Path.GetFileName(trimmed);
            var rootInfo = new FileInfo(trimmed);
            // A link that isn't a folder Windows can open: a file link, a broken one, a WSL link.
            if (!Directory.Exists(trimmed) && TryAttributes(trimmed)?.HasFlag(FileAttributes.ReparsePoint) == true)
            {
                // A dropped link (also a broken one, or a WSL link Windows can't open) goes as a link.
                var parentDir = Path.GetDirectoryName(trimmed);
                var targets = parentDir is null ? null : WslLinks.Targets(parentDir, [rootInfo]);
                if (LinkItem(rootInfo, name, targets) is { } rootLink)
                {
                    yield return rootLink;
                    continue;
                }
            }

            if (File.Exists(trimmed))
            {
                var fi = new FileInfo(trimmed);
                yield return LinkItem(fi, name, null) ?? new Item(trimmed, name, false, FileLength(fi), fi.LastWriteTimeUtc);
                continue;
            }

            if (!Directory.Exists(trimmed))
            {
                skip?.Invoke(name, "not found");
                continue;
            }

            var stack = new Stack<(DirectoryInfo Dir, string Rel)>();
            stack.Push((new DirectoryInfo(trimmed), name));
            while (stack.Count > 0)
            {
                var (dir, rel) = stack.Pop();
                List<FileSystemInfo> entries;
                try
                {
                    entries = dir.EnumerateFileSystemInfos("*", new EnumerationOptions { RecurseSubdirectories = false, AttributesToSkip = 0, IgnoreInaccessible = false }).ToList();
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    skip?.Invoke(rel + "/", ex.Message);
                    continue;
                }

                yield return new Item(dir.FullName, rel, true, 0, dir.LastWriteTimeUtc);
                var wslTargets = WslLinks.Targets(dir.FullName, entries);
                var subdirs = new List<(DirectoryInfo, string)>();
                foreach (var e in entries)
                {
                    var childRel = rel + "/" + e.Name;
                    var isLink = e.LinkTarget is not null || e.Attributes.HasFlag(FileAttributes.ReparsePoint);
                    if (isLink && LinkItem(e, childRel, wslTargets) is { } link)
                    {
                        yield return link;
                    }
                    else if (e is DirectoryInfo d)
                    {
                        if (!isLink && exclude?.Contains(d.FullName) != true)
                        {
                            subdirs.Add((d, childRel));
                        }
                    }
                    else if (e is FileInfo f)
                    {
                        yield return new Item(f.FullName, childRel, false, FileLength(f), f.LastWriteTimeUtc);
                    }
                }

                for (var i = subdirs.Count - 1; i >= 0; i--)
                {
                    stack.Push(subdirs[i]);
                }
            }
        }
    }

    private static FileAttributes? TryAttributes(string path)
    {
        try
        {
            return File.GetAttributes(path);
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>A link with a relative target, as a link item; null for anything else.</summary>
    private static Item? LinkItem(FileSystemInfo e, string rel, Dictionary<string, string>? wslTargets)
    {
        string? target;
        try
        {
            target = e.LinkTarget;
            if (target is not null && OperatingSystem.IsWindows())
            {
                target = target.Replace('\\', '/');
            }
        }
        catch (IOException)
        {
            target = null;
        }

        if (target is null && wslTargets is not null)
        {
            wslTargets.TryGetValue(e.Name, out target);
        }
        if (string.IsNullOrEmpty(target) || target.StartsWith('/') || target.Contains(':'))
        {
            return null;
        }

        return new Item(e.FullName, rel, false, 0, e.LastWriteTimeUtc, target);
    }

    /// <summary>The size of what reading the file gives (a link's target, not the link).</summary>
    private static long FileLength(FileInfo f)
    {
        try
        {
            if (f.LinkTarget is null)
            {
                return f.Length;
            }

            return f.ResolveLinkTarget(true) is FileInfo target && target.Exists ? target.Length : 0;
        }
        catch (IOException)
        {
            return 0; // reading it will tell what is wrong
        }
    }
}

/// <summary>
/// The targets of Linux links in a WSL folder opened from Windows (\\wsl.localhost\Ubuntu\...).
/// Windows shows those links as files it can't open or read, so WSL itself is asked: one
/// <c>wsl.exe readlink</c> per folder that has such links (node_modules/.bin), none otherwise.
/// </summary>
internal static class WslLinks
{
    /// <summary>Name -> target for the links among <paramref name="entries"/>; null when there are none.</summary>
    public static Dictionary<string, string>? Targets(string dir, List<FileSystemInfo> entries)
    {
        if (!OperatingSystem.IsWindows() || Split(dir) is not var (distro, linuxDir))
        {
            return null;
        }

        var names = entries.Where(e => e.Attributes.HasFlag(FileAttributes.ReparsePoint) && SafeLinkTarget(e) is null).Select(e => e.Name).ToList();
        if (names.Count == 0)
        {
            return null;
        }

        var found = new Dictionary<string, string>(StringComparer.Ordinal);
        try
        {
            foreach (var chunk in names.Chunk(200))
            {
                var psi = new System.Diagnostics.ProcessStartInfo("wsl.exe")
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    StandardOutputEncoding = System.Text.Encoding.UTF8,
                };
                foreach (var arg in new[] { "-d", distro, "--cd", linuxDir, "--exec", "sh", "-c", "for f; do printf '%s\\0' \"$(readlink -- \"$f\")\"; done", "sh" }.Concat(chunk))
                {
                    psi.ArgumentList.Add(arg);
                }

                using var p = System.Diagnostics.Process.Start(psi)!;
                _ = p.StandardError.ReadToEndAsync();
                var output = p.StandardOutput.ReadToEnd().Split('\0');
                if (!p.WaitForExit(30_000))
                {
                    p.Kill();
                    break;
                }

                for (var i = 0; i < chunk.Length && i < output.Length; i++)
                {
                    if (output[i].Length > 0)
                    {
                        found[chunk[i]] = output[i];
                    }
                }
            }
        }
        catch (Exception)
        {
            // No wsl.exe: the links are reported as left out, the rest goes on.
        }

        return found;
    }

    /// <summary>\\wsl.localhost\Ubuntu\home\me (or \\wsl$\...) -> ("Ubuntu", "/home/me"); null for other paths.</summary>
    internal static (string Distro, string LinuxPath)? Split(string path)
    {
        foreach (var prefix in new[] { @"\\wsl.localhost\", @"\\wsl$\" })
        {
            if (path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                var rest = path[prefix.Length..].Split('\\', 2);
                return rest[0].Length == 0 ? null : (rest[0], "/" + (rest.Length > 1 ? rest[1].Replace('\\', '/').TrimEnd('/') : ""));
            }
        }

        return null;
    }

    private static string? SafeLinkTarget(FileSystemInfo e)
    {
        try
        {
            return e.LinkTarget;
        }
        catch (IOException)
        {
            return null;
        }
    }
}

/// <summary>
/// A folder upload as one stream: the files are written into a tar archive that goes straight
/// into <c>tar -x</c> on the server, over an exec channel of the existing connection. No SFTP
/// handshake, no request per file or folder, so thousands of small files go at line speed.
/// Uses only tar, which every Linux, BSD and macOS server has; nothing is installed.
/// </summary>
internal static class TarUpload
{
    /// <summary>On cancel, files that started this close to the end may be half written on the server.</summary>
    internal const long CancelWindow = 32L << 20;

    /// <param name="bigFile">Gets the files over <see cref="TransferManager.BigFile"/>: they go by SFTP meanwhile.</param>
    /// <param name="bigFileLimit">Files over this size go to <paramref name="bigFile"/>; long.MaxValue sends everything here.</param>
    /// <param name="skip">Gets each file that can't be read (name, why): it is left out, the rest goes on.</param>
    public static async Task RunAsync(SshConnection conn, IReadOnlyList<string> roots, string remoteDir, Action<long> addBytes, Action fileDone, Action<LocalTree.Item> bigFile, Action<string, string> skip, CancellationToken ct, long bigFileLimit = TransferManager.BigFile, IReadOnlySet<string>? exclude = null)
    {
        using var readers = new SemaphoreSlim(ReadAheadParallel);
        await using var items = ReadAhead(roots, readers, skip, exclude, ct).GetAsyncEnumerator(ct);
        // The tar stream starts with the first thing it carries: big files alone (one dropped video)
        // need no tar at all, and the server's tar would wait forever on an empty stream.
        while (await items.MoveNextAsync().ConfigureAwait(false))
        {
            if (items.Current.Item.IsDirectory || items.Current.Item.Size <= bigFileLimit)
            {
                await StreamAsync(conn, items, remoteDir, addBytes, fileDone, bigFile, skip, bigFileLimit, ct).ConfigureAwait(false);
                return;
            }

            bigFile(items.Current.Item);
        }
    }

    /// <summary>Streams <paramref name="items"/> into <c>tar -x</c>, starting with the current one.</summary>
    private static async Task StreamAsync(SshConnection conn, IAsyncEnumerator<(LocalTree.Item Item, Task<byte[]>? Data)> items, string remoteDir, Action<long> addBytes, Action fileDone, Action<LocalTree.Item> bigFile, Action<string, string> skip, long bigFileLimit, CancellationToken ct)
    {
        var dir = RemotePath.ShellQuote(remoteDir);
        using var cmd = conn.Client.CreateCommand($"mkdir -p -- {dir} && cd -- {dir} && exec tar -xf -");
        // Not cancelled through the token: on cancel the half-written file is removed first.
        var exec = cmd.ExecuteAsync(CancellationToken.None);
        var recent = new List<(string Rel, long Start)>();
        long sent = 0;
        // tar stopped before the end (no permission, disk full): writes would wait for a window
        // the server never opens. Closing the channel ends them, and the server's error is shown.
        var writing = true;
        string? serverError = null;
        var stopped = exec.ContinueWith(_ =>
        {
            if (cmd.ExitStatus is { } code && code != 0)
            {
                serverError = ServerError(cmd.Error, code);
            }

            if (Volatile.Read(ref writing))
            {
                cmd.Dispose();
            }
        }, TaskScheduler.Default);
        try
        {
            await using (var channel = cmd.CreateInputStream())
            {
                // Small files would otherwise be one SSH packet for the header and one for the data.
                await using var buffered = new BufferedStream(channel, 256 << 10);
                using (ct.Register(() => cmd.CancelAsync()))
                {
                    await using var tar = new TarWriter(buffered, TarEntryFormat.Gnu, leaveOpen: true);
                    do
                    {
                        var (item, preread) = items.Current;
                        if (item.IsDirectory)
                        {
                            await tar.WriteEntryAsync(new GnuTarEntry(TarEntryType.Directory, item.Relative + "/")
                            {
                                Mode = ModeOf(item.Local, true),
                                ModificationTime = item.ModifiedUtc,
                            }, ct).ConfigureAwait(false);
                            continue;
                        }

                        if (item.Link is not null)
                        {
                            await tar.WriteEntryAsync(new GnuTarEntry(TarEntryType.SymbolicLink, item.Relative)
                            {
                                LinkName = item.Link,
                                Mode = (UnixFileMode)0b111_111_111,
                                ModificationTime = item.ModifiedUtc,
                            }, ct).ConfigureAwait(false);
                            fileDone();
                            continue;
                        }

                        if (item.Size > bigFileLimit)
                        {
                            bigFile(item);
                            continue;
                        }

                        // A file that can't be read (gone, locked, a broken link) is left out; the rest goes on.
                        Stream source;
                        try
                        {
                            var bytes = preread is null ? null : await preread.ConfigureAwait(false);
                            source = bytes is null
                                ? new FileStream(item.Local, FileMode.Open, FileAccess.Read, FileShare.ReadWrite, 1 << 20, FileOptions.SequentialScan)
                                : new MemoryStream(bytes, writable: false);
                        }
                        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                        {
                            skip(item.Relative, ex.Message);
                            continue;
                        }

                        recent.Add((item.Relative, sent));
                        recent.RemoveAll(r => r.Start < sent - CancelWindow);
                        await using var _source = source;
                        // The size goes in the header: a file that changed size since it was listed uses its size now.
                        await using var data = new CountingStream(source, n =>
                        {
                            sent += n;
                            addBytes(n);
                        });
                        await tar.WriteEntryAsync(new GnuTarEntry(TarEntryType.RegularFile, item.Relative)
                        {
                            Mode = ModeOf(item.Local, false),
                            ModificationTime = item.ModifiedUtc,
                            DataStream = data,
                        }, ct).ConfigureAwait(false);
                        fileDone();
                    }
                    while (await items.MoveNextAsync().ConfigureAwait(false));

                    await tar.DisposeAsync().ConfigureAwait(false); // the end-of-archive marker
                    await buffered.FlushAsync(ct).ConfigureAwait(false);
                    Volatile.Write(ref writing, false);
                }
            }

            await exec.ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException && !ct.IsCancellationRequested)
        {
            // The server may have stopped first (no space, no permission): its message is the useful one.
            await Task.WhenAny(stopped, Task.Delay(3000, CancellationToken.None)).ConfigureAwait(false);
            if (serverError is not null)
            {
                throw new IOException(serverError);
            }

            throw;
        }
        catch (Exception) when (ct.IsCancellationRequested)
        {
            await Task.WhenAny(stopped, Task.Delay(3000, CancellationToken.None)).ConfigureAwait(false);
            if (recent.Count > 0)
            {
                var names = string.Join(' ', recent.Select(r => RemotePath.ShellQuote(r.Rel)));
                await conn.RunAsync($"cd -- {dir} && rm -f -- {names}", CancellationToken.None).ConfigureAwait(false);
            }

            throw new OperationCanceledException(ct);
        }

        await stopped.ConfigureAwait(false);
        if (serverError is not null)
        {
            throw new IOException(serverError);
        }
    }

    /// <summary>Files up to this size are read ahead, several at once, while earlier ones are sent.</summary>
    private const int ReadAheadMax = 1 << 20;

    /// <summary>How many files ahead (at most 64 MiB in memory) and how many are read at the same time.</summary>
    private const int ReadAheadDepth = 64;
    private const int ReadAheadParallel = 8;

    /// <summary>
    /// The items in order, small files already being read in the background. Opening a file is the
    /// slow part on Windows (the antivirus scans it, about 2 ms a file), so reading one at a time
    /// would make a folder of small files slower than the network.
    /// </summary>
    private static async IAsyncEnumerable<(LocalTree.Item Item, Task<byte[]>? Data)> ReadAhead(IReadOnlyList<string> roots, SemaphoreSlim readers, Action<string, string> skip, IReadOnlySet<string>? exclude, [System.Runtime.CompilerServices.EnumeratorCancellation] CancellationToken ct)
    {
        var queue = System.Threading.Channels.Channel.CreateBounded<(LocalTree.Item, Task<byte[]>?)>(ReadAheadDepth);
        var producer = Task.Run(async () =>
        {
            try
            {
                foreach (var item in LocalTree.Walk(roots, skip, exclude))
                {
                    ct.ThrowIfCancellationRequested();
                    Task<byte[]>? data = null;
                    if (!item.IsDirectory && item.Link is null && item.Size <= ReadAheadMax)
                    {
                        await readers.WaitAsync(ct).ConfigureAwait(false);
                        data = Task.Run(() =>
                        {
                            try
                            {
                                return File.ReadAllBytes(item.Local);
                            }
                            finally
                            {
                                readers.Release();
                            }
                        }, CancellationToken.None);
                    }

                    await queue.Writer.WriteAsync((item, data), ct).ConfigureAwait(false);
                }

                queue.Writer.Complete();
            }
            catch (Exception ex)
            {
                queue.Writer.Complete(ex);
            }
        }, CancellationToken.None);

        await foreach (var x in queue.Reader.ReadAllAsync(ct).ConfigureAwait(false))
        {
            yield return x;
        }

        await producer.ConfigureAwait(false);
    }

    internal static string ServerError(string? stderr, int code)
    {
        var line = (stderr ?? "").Trim().Split('\n')[0].Trim();
        return line.Length > 0 ? "Server: " + line : $"Server: tar exited with code {code}";
    }

    /// <summary>The local permissions on Linux/macOS; Windows has none: rw-r--r--, folders rwxr-xr-x.</summary>
    private static UnixFileMode ModeOf(string path, bool directory)
    {
        const UnixFileMode file = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead;
        const UnixFileMode folder = file | UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute;
        if (!OperatingSystem.IsWindows())
        {
            try
            {
                return File.GetUnixFileMode(path) | UnixFileMode.UserRead | UnixFileMode.UserWrite;
            }
            catch (Exception)
            {
                // Fall through to the defaults.
            }
        }

        return directory ? folder : file;
    }

    /// <summary>A read-only view of a file that reports the bytes read (the progress bar).</summary>
    internal sealed class CountingStream(Stream inner, Action<long> onRead) : Stream
    {
        public override bool CanRead => true;

        public override bool CanSeek => inner.CanSeek;

        public override bool CanWrite => false;

        public override long Length => inner.Length;

        public override long Position { get => inner.Position; set => inner.Position = value; }

        public override int Read(byte[] buffer, int offset, int count) => Counted(inner.Read(buffer, offset, count));

        public override int Read(Span<byte> buffer) => Counted(inner.Read(buffer));

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            Counted(await inner.ReadAsync(buffer, cancellationToken).ConfigureAwait(false));

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        public override long Seek(long offset, SeekOrigin origin) => inner.Seek(offset, origin);

        public override void Flush()
        {
        }

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        private int Counted(int n)
        {
            if (n > 0)
            {
                onRead(n);
            }

            return n;
        }
    }
}
