using RickSSH.Core.Ssh;

namespace RickSSH.Core.Sftp;

/// <summary>
/// Copy and move between folders of one server, done by the server itself (nothing passes through
/// this PC): <c>cp -Rp</c> for copies, an SFTP rename for moves (<c>mv</c> when the rename can't,
/// e.g. across disks). Copies never overwrite: a name that is taken gets " (copy)". Moves skip
/// names that are taken and say so.
/// </summary>
public static class RemoteFileOps
{
    public sealed record Result(int Done, IReadOnlyList<string> Errors);

    /// <summary>"report.txt" → "report (copy).txt", then "report (copy 2).txt"; folders and dot files keep the whole name.</summary>
    public static string CopyName(string name, bool isDirectory, int n)
    {
        var tag = n <= 1 ? " (copy)" : $" (copy {n})";
        var dot = isDirectory ? -1 : name.LastIndexOf('.');
        return dot > 0 ? name[..dot] + tag + name[dot..] : name + tag;
    }

    /// <summary>The name itself if free, else the first free copy name.</summary>
    public static string FreeName(string name, bool isDirectory, Func<string, bool> taken)
    {
        if (!taken(name))
        {
            return name;
        }

        for (var n = 1; ; n++)
        {
            var candidate = CopyName(name, isDirectory, n);
            if (!taken(candidate))
            {
                return candidate;
            }
        }
    }

    /// <summary>True when <paramref name="dir"/> is <paramref name="path"/> or a folder inside it.</summary>
    public static bool IsInside(string path, string dir)
    {
        var p = path.Length > 1 ? path.TrimEnd('/') : path;
        var d = dir.Length > 1 ? dir.TrimEnd('/') : dir;
        return d == p || d.StartsWith(p == "/" ? "/" : p + "/", StringComparison.Ordinal);
    }

    public static async Task<Result> CopyAsync(SshConnection conn, IReadOnlyList<string> paths, string dir, CancellationToken ct)
    {
        var errors = new List<string>();
        var done = 0;
        foreach (var path in paths)
        {
            var name = RemotePath.Name(path);
            var isDir = await RemoteFs.KindAsync(conn, path, ct).ConfigureAwait(false) == RemoteFs.Kind.Directory;
            if (isDir && IsInside(path, dir))
            {
                errors.Add($"\"{name}\" can't be copied into itself.");
                continue;
            }

            var target = RemotePath.Combine(dir, FreeName(name, isDir, n => RemoteFs.KindAsync(conn, RemotePath.Combine(dir, n), ct).GetAwaiter().GetResult() != RemoteFs.Kind.Missing));
            var (code, output) = await conn.RunAsync($"cp -Rp -- {RemotePath.ShellQuote(path)} {RemotePath.ShellQuote(target)}", ct).ConfigureAwait(false);
            if (code == 0)
            {
                done++;
            }
            else
            {
                errors.Add($"\"{name}\": {Short(output)}");
            }
        }

        return new Result(done, errors);
    }

    public static async Task<Result> MoveAsync(SshConnection conn, IReadOnlyList<string> paths, string dir, CancellationToken ct)
    {
        var errors = new List<string>();
        var done = 0;
        foreach (var path in paths)
        {
            var name = RemotePath.Name(path);
            if (RemotePath.Parent(path) == (dir.Length > 1 ? dir.TrimEnd('/') : dir))
            {
                continue; // already there
            }

            if (IsInside(path, dir))
            {
                errors.Add($"\"{name}\" can't be moved into itself.");
                continue;
            }

            var target = RemotePath.Combine(dir, name);
            if (await RemoteFs.KindAsync(conn, target, ct).ConfigureAwait(false) != RemoteFs.Kind.Missing)
            {
                errors.Add($"\"{name}\" already exists in {dir}.");
                continue;
            }

            try
            {
                await RemoteFs.RenameAsync(conn, path, target, ct).ConfigureAwait(false);
                done++;
            }
            catch (Exception) when (!ct.IsCancellationRequested)
            {
                // e.g. another disk: the server's own mv copies and removes.
                var (code, output) = await conn.RunAsync($"mv -- {RemotePath.ShellQuote(path)} {RemotePath.ShellQuote(target)}", ct).ConfigureAwait(false);
                if (code == 0)
                {
                    done++;
                }
                else
                {
                    errors.Add($"\"{name}\": {Short(output)}");
                }
            }
        }

        return new Result(done, errors);
    }

    private static string Short(string output)
    {
        var line = output.Trim().Split('\n')[0].Trim();
        return line.Length == 0 ? "failed" : line.Length > 160 ? line[..160] + "…" : line;
    }
}
