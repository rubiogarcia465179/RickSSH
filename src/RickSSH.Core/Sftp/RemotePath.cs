namespace RickSSH.Core.Sftp;

/// <summary>POSIX path helpers for the server side (never use System.IO.Path for remote paths).</summary>
public static class RemotePath
{
    public static string Combine(string dir, string name)
    {
        if (name.StartsWith('/'))
        {
            return name;
        }

        return dir.EndsWith('/') ? dir + name : dir + "/" + name;
    }

    public static string Parent(string path)
    {
        var trimmed = path.Length > 1 ? path.TrimEnd('/') : path;
        var i = trimmed.LastIndexOf('/');
        return i <= 0 ? "/" : trimmed[..i];
    }

    public static string Name(string path)
    {
        var trimmed = path.Length > 1 ? path.TrimEnd('/') : path;
        return trimmed[(trimmed.LastIndexOf('/') + 1)..];
    }

    /// <summary>Single-quotes a path for POSIX shells.</summary>
    public static string ShellQuote(string path) => "'" + path.Replace("'", "'\\''") + "'";
}
