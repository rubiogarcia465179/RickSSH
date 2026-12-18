using Renci.SshNet;
using Renci.SshNet.Common;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Sftp;

/// <summary>
/// File operations on a server, by SFTP when it offers it, else by plain shell commands on an exec
/// channel (never typed into your terminal). Routers such as Juniper's Junos switch SFTP off unless
/// configured; their root shell still has <c>stat</c>, <c>mkdir</c>, <c>mv</c>, <c>rm</c> and
/// <c>tar</c>, so the files panel works the same without changing anything on the device.
/// </summary>
public static class RemoteFs
{
    /// <summary>The SFTP channel, or null when the server refused the subsystem (remembered per connection).</summary>
    public static async Task<SftpClient?> TrySftpAsync(SshConnection conn)
    {
        if (conn.NoSftp)
        {
            return null;
        }

        try
        {
            return await conn.GetSftpAsync().ConfigureAwait(false);
        }
        catch (SshException ex) when (IsNoSubsystem(ex))
        {
            conn.NoSftp = true;
            return null;
        }
    }

    /// <summary>"Subsystem 'sftp' could not be executed." (SSH.NET), whatever the exact wording.</summary>
    internal static bool IsNoSubsystem(Exception ex) => ex.Message.Contains("ubsystem", StringComparison.OrdinalIgnoreCase);

    public static async Task<(string Path, List<RemoteEntry> Entries)> ListAsync(SshConnection conn, string? path, CancellationToken ct)
    {
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            return await SftpOps.ListAsync(sftp, path, ct).ConfigureAwait(false);
        }

        var (code, output, error) = await conn.RunSplitAsync(ListCommand(path), ct).ConfigureAwait(false);
        var parsed = ParseList(output);
        if (code == 3 || parsed is null)
        {
            throw new IOException(ShellError(error, code, "Can't open " + (path ?? "the home folder")));
        }

        return parsed.Value;
    }

    /// <summary>The home folder (where exec channels start).</summary>
    public static async Task<string> HomeAsync(SshConnection conn, CancellationToken ct = default)
    {
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            return sftp.WorkingDirectory;
        }

        var (_, output, _) = await conn.RunSplitAsync("pwd", ct).ConfigureAwait(false);
        var home = output.Trim();
        return home.StartsWith('/') ? home : "/";
    }

    public static async Task MkdirAsync(SshConnection conn, string path, CancellationToken ct = default)
    {
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            await sftp.CreateDirectoryAsync(path, ct).ConfigureAwait(false);
            return;
        }

        await ShellAsync(conn, $"mkdir -- {RemotePath.ShellQuote(path)}", ct).ConfigureAwait(false);
    }

    /// <summary>Creates an empty file; refuses when the name is already taken (never empties a file).</summary>
    public static async Task CreateFileAsync(SshConnection conn, string path, CancellationToken ct = default)
    {
        var q = RemotePath.ShellQuote(path);
        var sftp = await conn.HasTarAsync().ConfigureAwait(false) ? null : await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is null)
        {
            await ShellAsync(conn, $"if [ -e {q} ] || [ -L {q} ]; then echo \"{RemotePath.Name(path)} already exists\" >&2; exit 1; fi; : > {q}", ct).ConfigureAwait(false);
            return;
        }

        if (await sftp.ExistsAsync(path, ct).ConfigureAwait(false))
        {
            throw new IOException($"{RemotePath.Name(path)} already exists");
        }

        await using var _ = await sftp.OpenAsync(path, FileMode.CreateNew, FileAccess.Write, ct).ConfigureAwait(false);
    }

    /// <summary>Renames or moves; never replaces an existing name (like an SFTP rename).</summary>
    public static async Task RenameAsync(SshConnection conn, string from, string to, CancellationToken ct = default)
    {
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            await sftp.RenameFileAsync(from, to, ct).ConfigureAwait(false);
            return;
        }

        var t = RemotePath.ShellQuote(to);
        await ShellAsync(conn, $"if [ -e {t} ] || [ -L {t} ]; then echo \"{RemotePath.Name(to)} already exists\" >&2; exit 1; fi; mv -- {RemotePath.ShellQuote(from)} {t}", ct).ConfigureAwait(false);
    }

    /// <summary>
    /// Deletes files and folders. Servers with a POSIX shell get one <c>rm -rf</c>: deleting by SFTP
    /// takes three round trips per file, so a folder like node_modules took minutes, with nothing to see.
    /// </summary>
    public static async Task DeleteAsync(SshConnection conn, IReadOnlyList<string> paths, CancellationToken ct = default)
    {
        if (paths.Count > 0 && await conn.HasTarAsync().ConfigureAwait(false))
        {
            await ShellAsync(conn, "rm -rf -- " + string.Join(' ', paths.Select(RemotePath.ShellQuote)), ct).ConfigureAwait(false);
            return;
        }

        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            foreach (var path in paths)
            {
                await SftpOps.DeleteRecursiveAsync(sftp, path, ct).ConfigureAwait(false);
            }

            return;
        }

        if (paths.Count > 0)
        {
            await ShellAsync(conn, "rm -rf -- " + string.Join(' ', paths.Select(RemotePath.ShellQuote)), ct).ConfigureAwait(false);
        }
    }

    public enum Kind
    {
        Missing,
        File,
        Directory,
    }

    public static async Task<Kind> KindAsync(SshConnection conn, string path, CancellationToken ct = default)
    {
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            if (!await sftp.ExistsAsync(path, ct).ConfigureAwait(false))
            {
                return Kind.Missing;
            }

            return (await sftp.GetAttributesAsync(path, ct).ConfigureAwait(false)).IsDirectory ? Kind.Directory : Kind.File;
        }

        var q = RemotePath.ShellQuote(path);
        var (_, output, _) = await conn.RunSplitAsync($"if [ -d {q} ]; then echo d; elif [ -e {q} ] || [ -L {q} ]; then echo f; else echo n; fi", ct).ConfigureAwait(false);
        return output.Trim() switch
        {
            "d" => Kind.Directory,
            "f" => Kind.File,
            _ => Kind.Missing,
        };
    }

    /// <summary>Reads a whole (small) file, e.g. to edit it on this PC.</summary>
    public static async Task<byte[]> ReadFileAsync(SshConnection conn, string path, long maxBytes, CancellationToken ct = default)
    {
        using var buffer = new MemoryStream();
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            if ((await sftp.GetAttributesAsync(path, ct).ConfigureAwait(false)).Size > maxBytes)
            {
                throw new IOException($"{RemotePath.Name(path)} is larger than {maxBytes >> 20} MB.");
            }

            await sftp.DownloadFileAsync(path, buffer, ct).ConfigureAwait(false);
            return buffer.ToArray();
        }

        // head -c stops a file that is too big from filling this PC's memory; one byte more tells.
        using var cmd = conn.Client.CreateCommand($"head -c {maxBytes + 1} -- {RemotePath.ShellQuote(path)}");
        var exec = cmd.ExecuteAsync(ct);
        await cmd.OutputStream.CopyToAsync(buffer, ct).ConfigureAwait(false);
        await exec.ConfigureAwait(false);
        if (cmd.ExitStatus is { } code && code != 0)
        {
            throw new IOException(ShellError(cmd.Error, code, "Can't read " + RemotePath.Name(path)));
        }

        if (buffer.Length > maxBytes)
        {
            throw new IOException($"{RemotePath.Name(path)} is larger than {maxBytes >> 20} MB.");
        }

        return buffer.ToArray();
    }

    /// <summary>
    /// Replaces a file's contents, keeping its owner and permissions (a script stays executable,
    /// a key stays private). Over the shell the bytes go to a temporary file next to it first, so
    /// a full disk or a lost connection leaves the original as it was.
    /// </summary>
    public static async Task WriteFileAsync(SshConnection conn, string path, byte[] data, CancellationToken ct = default)
    {
        var sftp = await TrySftpAsync(conn).ConfigureAwait(false);
        if (sftp is not null)
        {
            using var source = new MemoryStream(data, writable: false);
            await sftp.UploadFileAsync(source, path, true, null, ct).ConfigureAwait(false);
            return;
        }

        var q = RemotePath.ShellQuote(path);
        var script = $"p={q}; t=\"$p.rickssh-$$\"; " +
                     "if ! cat > \"$t\"; then rm -f \"$t\"; exit 1; fi; " +
                     $"if [ $(( $(wc -c < \"$t\") )) -ne {data.Length} ]; then rm -f \"$t\"; echo 'Not saved: the server could not store the whole file (disk full?)' >&2; exit 1; fi; " +
                     "cat \"$t\" > \"$p\" && rm -f \"$t\"";
        using var cmd = conn.Client.CreateCommand(script);
        var exec = cmd.ExecuteAsync(ct);
        await using (var input = cmd.CreateInputStream())
        {
            await input.WriteAsync(data, ct).ConfigureAwait(false);
        }

        await exec.ConfigureAwait(false);
        if (cmd.ExitStatus is { } code && code != 0)
        {
            throw new IOException(ShellError(cmd.Error, code, "Not saved"));
        }
    }

    // ---------------------------------------------------------------- listing over the shell

    private const string LinksMarker = "::rickssh-dir-links::";

    /// <summary>
    /// cd (exit 3 if it can't), print the folder, then one "mode/size/mtime/name" line per entry
    /// (dot files too) and, after a marker, the links that point to folders. Only POSIX sh and
    /// <c>stat -c</c> (GNU coreutils and BusyBox both have it). A '/' can't be in a name, so it separates.
    /// </summary>
    internal static string ListCommand(string? path)
    {
        var cd = string.IsNullOrWhiteSpace(path) || path == "~" ? "cd" : "cd -- " + RemotePath.ShellQuote(path);
        return $"{cd} || exit 3; pwd; LC_ALL=C stat -c '%A/%s/%Y/%n' -- * .[!.]* ..?* 2>/dev/null; echo '{LinksMarker}'; " +
               "for f in * .[!.]* ..?*; do if [ -L \"$f\" ] && [ -d \"$f\" ]; then printf '%s\\n' \"$f\"; fi; done; exit 0";
    }

    internal static (string Path, List<RemoteEntry> Entries)? ParseList(string output)
    {
        var lines = output.Replace("\r", "").Split('\n');
        if (lines.Length == 0 || !lines[0].StartsWith('/'))
        {
            return null;
        }

        var dir = lines[0];
        var i = 1;
        var raw = new List<(string Mode, long Size, long Mtime, string Name)>();
        for (; i < lines.Length && lines[i] != LinksMarker; i++)
        {
            var parts = lines[i].Split('/', 4);
            if (parts.Length == 4 && parts[0].Length >= 10 && long.TryParse(parts[1], out var size) && long.TryParse(parts[2], out var mtime) && parts[3] is not ("." or ".." or ""))
            {
                raw.Add((parts[0], size, mtime, parts[3]));
            }
        }

        var dirLinks = new HashSet<string>(lines.Skip(i + 1).Where(l => l.Length > 0), StringComparer.Ordinal);
        var list = raw.Select(r =>
        {
            var link = r.Mode[0] == 'l';
            var isDir = r.Mode[0] == 'd' || (link && dirLinks.Contains(r.Name));
            return new RemoteEntry(r.Name, RemotePath.Combine(dir, r.Name), isDir, link, r.Size, DateTimeOffset.FromUnixTimeSeconds(r.Mtime).LocalDateTime, r.Mode[..10]);
        }).ToList();
        list.Sort((a, b) => a.IsDirectory != b.IsDirectory
            ? (a.IsDirectory ? -1 : 1)
            : string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        return (dir, list);
    }

    private static async Task ShellAsync(SshConnection conn, string command, CancellationToken ct)
    {
        var (code, _, error) = await conn.RunSplitAsync(command, ct).ConfigureAwait(false);
        if (code != 0)
        {
            throw new IOException(ShellError(error, code, "The server refused"));
        }
    }

    private static string ShellError(string error, int code, string fallback)
    {
        var line = error.Trim().Split('\n')[0].Trim();
        return line.Length > 0 ? line : $"{fallback} (exit code {code}).";
    }
}
