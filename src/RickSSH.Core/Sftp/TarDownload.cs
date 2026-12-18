using System.Formats.Tar;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Sftp;

public sealed partial class TransferManager
{
    /// <summary>
    /// Downloads without SFTP (switched off on the server, e.g. Junos routers): each item comes as
    /// a <c>tar -c</c> stream on an exec channel and is unpacked here. Files and whole folders.
    /// </summary>
    private static async Task TarDownloadAsync(SshConnection conn, IReadOnlyList<string> remotePaths, string localDir, Reporter report, CancellationToken ct)
    {
        if (!await conn.HasTarAsync().ConfigureAwait(false))
        {
            throw new IOException("This server offers neither SFTP nor tar, so files can't be downloaded from it.");
        }

        // Sizes for the progress bar (paths are absolute, so find can't take them for options).
        var all = string.Join(' ', remotePaths.Select(RemotePath.ShellQuote));
        var (_, sizes, _) = await conn.RunSplitAsync($"find {all} -type f -exec stat -c %s {{}} + 2>/dev/null", ct).ConfigureAwait(false);
        var list = sizes.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(x => long.TryParse(x.Trim(), out var n) ? n : 0).ToList();
        report.Start(list.Sum(), list.Count);

        Directory.CreateDirectory(localDir);
        var root = Path.GetFullPath(localDir);
        foreach (var remote in remotePaths)
        {
            // "./name" keeps a name that starts with "-" from being read as an option, in any tar.
            using var cmd = conn.Client.CreateCommand($"cd -- {RemotePath.ShellQuote(RemotePath.Parent(remote))} && exec tar -cf - {RemotePath.ShellQuote("./" + RemotePath.Name(remote))}");
            var exec = cmd.ExecuteAsync(CancellationToken.None);
            string? current = null;
            try
            {
                using (ct.Register(() => cmd.CancelAsync()))
                {
                    using var reader = new TarReader(cmd.OutputStream, leaveOpen: true);
                    while (await reader.GetNextEntryAsync(copyData: false, ct).ConfigureAwait(false) is { } entry)
                    {
                        var local = LocalPathFor(root, entry.Name);
                        if (local is null)
                        {
                            continue;
                        }

                        if (entry.EntryType == TarEntryType.Directory)
                        {
                            Directory.CreateDirectory(local);
                            continue;
                        }

                        if (entry.EntryType is not (TarEntryType.RegularFile or TarEntryType.V7RegularFile or TarEntryType.ContiguousFile))
                        {
                            continue; // links and devices: not files you can open on this PC
                        }

                        Directory.CreateDirectory(Path.GetDirectoryName(local)!);
                        current = local;
                        await using (var fs = new FileStream(local, FileMode.Create, FileAccess.Write, FileShare.None, DiskBuffer, FileOptions.Asynchronous))
                        {
                            // An empty file has no data stream at all: it is created empty.
                            if (entry.DataStream is not null)
                            {
                                var buffer = new byte[1 << 16];
                                int n;
                                while ((n = await entry.DataStream.ReadAsync(buffer, ct).ConfigureAwait(false)) > 0)
                                {
                                    await fs.WriteAsync(buffer.AsMemory(0, n), ct).ConfigureAwait(false);
                                    report.Add(n);
                                }
                            }
                        }

                        File.SetLastWriteTimeUtc(local, entry.ModificationTime.UtcDateTime);
                        current = null;
                        report.FileDone();
                    }
                }

                await exec.ConfigureAwait(false);
            }
            catch (Exception) when (current is not null)
            {
                // A half-written file would look complete in Explorer.
                try
                {
                    File.Delete(current);
                }
                catch (IOException)
                {
                }

                ct.ThrowIfCancellationRequested();
                throw;
            }

            ct.ThrowIfCancellationRequested();
            if (cmd.ExitStatus is { } code && code != 0)
            {
                var line = (cmd.Error ?? "").Trim().Split('\n')[0].Trim();
                throw new IOException(line.Length > 0 ? "Server: " + line : $"Server: tar exited with code {code}");
            }
        }
    }

    /// <summary>Where a tar entry goes under <paramref name="root"/>; null for names that would leave it.</summary>
    internal static string? LocalPathFor(string root, string entryName)
    {
        var parts = entryName.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries).Where(p => p != ".").ToList();
        if (parts.Count == 0 || parts.Any(p => p == ".."))
        {
            return null;
        }

        var full = Path.GetFullPath(Path.Combine([root, .. parts.Select(SafeLocalName)]));
        return full.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ? full : null;
    }
}
