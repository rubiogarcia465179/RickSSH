using System.Diagnostics;
using System.Formats.Tar;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Sftp;

/// <summary>
/// Uploads from a WSL folder (\\wsl.localhost\Ubuntu\...): WSL's own tar packs the files and the
/// stream goes straight into <c>tar -x</c> on the server. Windows reading each file of a WSL
/// folder goes through a slow file-sharing bridge (about 16 times slower for small files);
/// inside WSL, tar reads them at disk speed, and Linux links stay links.
/// </summary>
internal static class WslTarUpload
{
    /// <summary>The upload as (distro, Linux folder, names in it) when every item is in one WSL folder; else null.</summary>
    public static (string Distro, string Parent, List<string> Names)? Plan(IReadOnlyList<string> roots)
    {
        if (!OperatingSystem.IsWindows() || roots.Count == 0)
        {
            return null;
        }

        string? distro = null, parent = null;
        var names = new List<string>();
        foreach (var root in roots)
        {
            if (WslLinks.Split(root.TrimEnd('\\', '/')) is not var (d, linux))
            {
                return null;
            }

            var slash = linux.LastIndexOf('/');
            var (par, name) = (slash <= 0 ? "/" : linux[..slash], linux[(slash + 1)..]);
            // A name starting with "-" would read as an option to tar: the normal way handles those.
            if (name.Length == 0 || name.StartsWith('-') || (distro is not null && (!string.Equals(distro, d, StringComparison.OrdinalIgnoreCase) || parent != par)))
            {
                return null;
            }

            (distro, parent) = (d, par);
            names.Add(name);
        }

        return (distro!, parent!, names);
    }

    /// <summary>A local path under the plan's folder, as tar names it ("Inventory/node_modules").</summary>
    public static string? Relative((string Distro, string Parent, List<string> Names) plan, string localPath)
    {
        if (WslLinks.Split(localPath.TrimEnd('\\', '/')) is not var (_, linux))
        {
            return null;
        }

        var prefix = plan.Parent == "/" ? "/" : plan.Parent + "/";
        return linux.StartsWith(prefix, StringComparison.Ordinal) ? linux[prefix.Length..] : null;
    }

    public static async Task RunAsync(SshConnection conn, (string Distro, string Parent, List<string> Names) plan, IReadOnlyCollection<string> excluded,
        string remoteDir, Action<long, int> start, Action<long> addBytes, Action fileDone, Action<string, string> skip, CancellationToken ct)
    {
        // Sizes for the progress bar, from WSL too (quick there).
        var prune = excluded.Count == 0 ? "" : "\\( " + string.Join(" -o ", excluded.Select((_, i) => $"-path \"$X{i}\"")) + " \\) -prune -o ";
        var sizes = await WslRunAsync(plan, ["sh", "-c", $"{string.Join("; ", excluded.Select((x, i) => $"X{i}={Sh(x)}"))}{(excluded.Count > 0 ? "; " : "")}find \"$@\" {prune}-type f -printf '%s\\n'", "sh", .. plan.Names], ct).ConfigureAwait(false);
        var list = sizes.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(x => long.TryParse(x, out var n) ? n : 0).ToList();
        start(list.Sum(), list.Count);

        var psi = Wsl(plan, ["tar", "-cf", "-", "--format=gnu", "--anchored", "--no-wildcards", .. excluded.Select(x => "--exclude=" + x), "--", .. plan.Names]);
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        using var tarProc = Process.Start(psi) ?? throw new IOException("wsl.exe did not start.");
        var stderr = tarProc.StandardError.ReadToEndAsync(CancellationToken.None);

        var dir = RemotePath.ShellQuote(remoteDir);
        using var cmd = conn.Client.CreateCommand($"mkdir -p -- {dir} && cd -- {dir} && exec tar -xf -");
        var exec = cmd.ExecuteAsync(CancellationToken.None);
        var recent = new List<(string Rel, long Start)>();
        long sent = 0;
        var writing = true;
        string? serverError = null;
        var stopped = exec.ContinueWith(_ =>
        {
            if (cmd.ExitStatus is { } code && code != 0)
            {
                serverError = TarUpload.ServerError(cmd.Error, code);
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
                await using var buffered = new BufferedStream(channel, 256 << 10);
                using (ct.Register(() =>
                {
                    Kill(tarProc);
                    cmd.CancelAsync();
                }))
                {
                    // Entries are read and written again (not copied blindly): that counts files and
                    // bytes for the progress bar, and tells which file was being written on Cancel.
                    using var reader = new TarReader(tarProc.StandardOutput.BaseStream, leaveOpen: true);
                    await using var writer = new TarWriter(buffered, TarEntryFormat.Gnu, leaveOpen: true);
                    while (await reader.GetNextEntryAsync(copyData: false, ct).ConfigureAwait(false) is { } entry)
                    {
                        // A fresh entry (setting DataStream on the one read would close its data).
                        var isFile = entry.EntryType is TarEntryType.RegularFile or TarEntryType.V7RegularFile or TarEntryType.ContiguousFile;
                        var type = isFile ? TarEntryType.RegularFile : entry.EntryType;
                        if (type is not (TarEntryType.RegularFile or TarEntryType.Directory or TarEntryType.SymbolicLink or TarEntryType.HardLink))
                        {
                            skip(entry.Name, "not a file, folder or link");
                            continue;
                        }

                        var copy = new GnuTarEntry(type, entry.Name)
                        {
                            Mode = entry.Mode,
                            ModificationTime = entry.ModificationTime,
                        };
                        if (type is TarEntryType.SymbolicLink or TarEntryType.HardLink)
                        {
                            copy.LinkName = entry.LinkName;
                        }

                        if (isFile && entry.DataStream is { } data)
                        {
                            recent.Add((entry.Name, sent));
                            recent.RemoveAll(r => r.Start < sent - TarUpload.CancelWindow);
                            copy.DataStream = new KnownLengthStream(data, entry.Length, n =>
                            {
                                sent += n;
                                addBytes(n);
                            });
                        }

                        await writer.WriteEntryAsync(copy, ct).ConfigureAwait(false);
                        if (isFile)
                        {
                            fileDone();
                        }
                    }

                    // tar pads its output after the last entry; read it out, or tar waits on a full pipe.
                    await tarProc.StandardOutput.BaseStream.CopyToAsync(Stream.Null, ct).ConfigureAwait(false);
                    await writer.DisposeAsync().ConfigureAwait(false);
                    await buffered.FlushAsync(ct).ConfigureAwait(false);
                    Volatile.Write(ref writing, false);
                }
            }

            await exec.ConfigureAwait(false);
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
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            Kill(tarProc);
            await Task.WhenAny(stopped, Task.Delay(3000, CancellationToken.None)).ConfigureAwait(false);
            if (serverError is not null)
            {
                throw new IOException(serverError);
            }

            throw;
        }

        await stopped.ConfigureAwait(false);
        if (serverError is not null)
        {
            throw new IOException(serverError);
        }

        // WSL's tar goes on past files it can't read (exit code 1 or 2) and says which: those are left out.
        await tarProc.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
        foreach (var line in (await stderr.ConfigureAwait(false)).Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (line.StartsWith("tar: ", StringComparison.Ordinal) && !line.Contains("Exiting with failure", StringComparison.Ordinal))
            {
                var text = line[5..];
                var colon = text.IndexOf(": ", StringComparison.Ordinal);
                skip(colon > 0 ? text[..colon] : text, colon > 0 ? text[(colon + 2)..] : "could not be read");
            }
        }
    }

    private static ProcessStartInfo Wsl((string Distro, string Parent, List<string> Names) plan, IEnumerable<string> command)
    {
        var psi = new ProcessStartInfo("wsl.exe") { UseShellExecute = false, CreateNoWindow = true };
        foreach (var a in new[] { "-d", plan.Distro, "--cd", plan.Parent, "--exec" }.Concat(command))
        {
            psi.ArgumentList.Add(a);
        }

        return psi;
    }

    private static async Task<string> WslRunAsync((string Distro, string Parent, List<string> Names) plan, IEnumerable<string> command, CancellationToken ct)
    {
        var psi = Wsl(plan, command);
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        using var p = Process.Start(psi) ?? throw new IOException("wsl.exe did not start.");
        var err = p.StandardError.ReadToEndAsync(ct);
        var output = await p.StandardOutput.ReadToEndAsync(ct).ConfigureAwait(false);
        await p.WaitForExitAsync(ct).ConfigureAwait(false);
        await err.ConfigureAwait(false);
        return output;
    }

    /// <summary>
    /// A file's data as it comes out of WSL's tar, with the size from its header. TarWriter copies a
    /// stream it can't seek only into a stream it can; this one tells its length, so it needn't.
    /// </summary>
    private sealed class KnownLengthStream(Stream inner, long length, Action<long> onRead) : Stream
    {
        private long _position;

        public override bool CanRead => true;

        public override bool CanSeek => true;

        public override bool CanWrite => false;

        public override long Length => length;

        public override long Position { get => _position; set => Seek(value, SeekOrigin.Begin); }

        public override int Read(byte[] buffer, int offset, int count) => Counted(inner.Read(buffer, offset, count));

        public override int Read(Span<byte> buffer) => Counted(inner.Read(buffer));

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            Counted(await inner.ReadAsync(buffer, cancellationToken).ConfigureAwait(false));

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            ReadAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();

        /// <summary>Only "stay where you are" works: the data can be read once, in order.</summary>
        public override long Seek(long offset, SeekOrigin origin)
        {
            var target = origin switch { SeekOrigin.Begin => offset, SeekOrigin.Current => _position + offset, _ => length + offset };
            return target == _position ? _position : throw new NotSupportedException("The data can only be read in order.");
        }

        public override void Flush()
        {
        }

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        private int Counted(int n)
        {
            if (n > 0)
            {
                _position += n;
                onRead(n);
            }

            return n;
        }
    }

    private static string Sh(string s) => "'" + s.Replace("'", "'\\''") + "'";

    private static void Kill(Process p)
    {
        try
        {
            p.Kill(true);
        }
        catch (Exception)
        {
            // Already ended.
        }
    }
}

/// <summary>
/// Folders that make an upload huge and are usually rebuilt on the server (node_modules, .git,
/// virtual environments, caches). Found before an upload so the user can choose to leave them out.
/// </summary>
public static class HeavyFolders
{
    public static readonly string[] Names = ["node_modules", ".git", ".venv", "venv", "__pycache__", ".next", ".nuxt", ".cache", ".gradle", ".pytest_cache", ".tox"];

    /// <summary>One folder found: its full local path, files and bytes in it; Partial = counting stopped early.</summary>
    public sealed record Found(string Path, string Name, long Files, long Bytes, bool Partial);

    /// <summary>The heavy folders in the items about to be uploaded (not those inside another one).</summary>
    public static async Task<List<Found>> FindAsync(IReadOnlyList<string> roots, CancellationToken ct = default)
    {
        if (WslTarUpload.Plan(roots) is { } plan)
        {
            try
            {
                return await FindInWslAsync(roots, plan, ct).ConfigureAwait(false);
            }
            catch (Exception)
            {
                return [];
            }
        }

        return await Task.Run(() => FindLocal(roots, TimeSpan.FromSeconds(3)), ct).ConfigureAwait(false);
    }

    private static async Task<List<Found>> FindInWslAsync(IReadOnlyList<string> roots, (string Distro, string Parent, List<string> Names) plan, CancellationToken ct)
    {
        var test = string.Join(" -o ", Names.Select(n => $"-name '{n}'"));
        var script = $"find \"$@\" -mindepth 1 -type d \\( {test} \\) -prune -print | while IFS= read -r d; do printf '%s\\t%s\\t%s\\n' \"$d\" \"$(find \"$d\" -type f | wc -l)\" \"$(du -sb -- \"$d\" | cut -f1)\"; done";
        var psi = new ProcessStartInfo("wsl.exe") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var a in new[] { "-d", plan.Distro, "--cd", plan.Parent, "--exec", "sh", "-c", script, "sh" }.Concat(plan.Names))
        {
            psi.ArgumentList.Add(a);
        }

        using var p = Process.Start(psi)!;
        _ = p.StandardError.ReadToEndAsync(ct);
        var output = await p.StandardOutput.ReadToEndAsync(ct).ConfigureAwait(false);
        await p.WaitForExitAsync(ct).ConfigureAwait(false);
        var parentLocal = Path.GetDirectoryName(roots[0].TrimEnd('\\', '/'))!;
        var found = new List<Found>();
        foreach (var line in output.Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            var f = line.Split('\t');
            if (f.Length == 3 && long.TryParse(f[1].Trim(), out var files) && long.TryParse(f[2].Trim(), out var bytes))
            {
                var rel = f[0];
                found.Add(new Found(Path.Combine(parentLocal, rel.Replace('/', '\\')), rel, files, bytes, false));
            }
        }

        return found;
    }

    private static List<Found> FindLocal(IReadOnlyList<string> roots, TimeSpan budget)
    {
        var clock = Stopwatch.StartNew();
        var found = new List<Found>();
        var stack = new Stack<(DirectoryInfo Dir, string Rel)>();
        foreach (var r in roots)
        {
            var t = r.TrimEnd('\\', '/');
            if (Directory.Exists(t))
            {
                stack.Push((new DirectoryInfo(t), Path.GetFileName(t)));
            }
        }

        while (stack.Count > 0 && clock.Elapsed < budget)
        {
            var (dir, rel) = stack.Pop();
            IEnumerable<DirectoryInfo> subs;
            try
            {
                subs = dir.EnumerateDirectories().ToList();
            }
            catch (Exception)
            {
                continue;
            }

            foreach (var d in subs)
            {
                if (d.Attributes.HasFlag(FileAttributes.ReparsePoint))
                {
                    continue;
                }

                if (Names.Contains(d.Name, StringComparer.OrdinalIgnoreCase))
                {
                    long files = 0, bytes = 0;
                    var partial = false;
                    try
                    {
                        foreach (var f in d.EnumerateFiles("*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true, AttributesToSkip = 0 }))
                        {
                            files++;
                            bytes += f.Length;
                            if ((files & 255) == 0 && clock.Elapsed > budget)
                            {
                                partial = true;
                                break;
                            }
                        }
                    }
                    catch (Exception)
                    {
                        partial = true;
                    }

                    found.Add(new Found(d.FullName, rel + "/" + d.Name, files, bytes, partial));
                }
                else
                {
                    stack.Push((d, rel + "/" + d.Name));
                }
            }
        }

        return found;
    }
}
