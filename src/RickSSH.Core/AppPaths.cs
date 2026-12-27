namespace RickSSH.Core;

/// <summary>
/// Where RickSSH keeps its data. Everything lives in the user's own profile folders
/// (or next to the exe in portable mode). Nothing outside these folders is written.
/// </summary>
public sealed class AppPaths
{
    public AppPaths(string configDir, string secretDir)
    {
        ConfigDir = configDir;
        SecretDir = secretDir;
        TempDir = Path.Combine(Path.GetTempPath(), "RickSSH");
        Directory.CreateDirectory(ConfigDir);
        Directory.CreateDirectory(SecretDir);
    }

    /// <summary>Roaming data: sessions, settings, known hosts.</summary>
    public string ConfigDir { get; }

    /// <summary>Machine-local data: the DPAPI vault (DPAPI blobs do not roam between machines).</summary>
    public string SecretDir { get; }

    /// <summary>Scratch area for clipboard downloads.</summary>
    public string TempDir { get; }

    public string Sessions => Path.Combine(ConfigDir, "sessions.json");
    public string Settings => Path.Combine(ConfigDir, "settings.json");
    public string KnownHosts => Path.Combine(ConfigDir, "known_hosts.json");
    public string WindowState => Path.Combine(ConfigDir, "window.json");
    public string Vault => Path.Combine(SecretDir, "vault.bin");
    /// <summary>Where the sync folder is; each computer has its own.</summary>
    public string Sync => Path.Combine(SecretDir, "sync.json");
    public string WebViewData => Path.Combine(SecretDir, "WebView2");

    public static AppPaths Default()
    {
        var exeDir = AppContext.BaseDirectory;
        if (File.Exists(Path.Combine(exeDir, "portable.flag")))
        {
            var data = Path.Combine(exeDir, "data");
            return new AppPaths(data, data);
        }

        return new AppPaths(
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "RickSSH"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RickSSH"));
    }
}

internal static class AtomicFile
{
    /// <summary>Write to a temp file, then rename over the target, so a crash never leaves half a file.</summary>
    public static void WriteAllText(string path, string contents)
    {
        var tmp = path + ".tmp";
        File.WriteAllText(tmp, contents);
        File.Move(tmp, path, overwrite: true);
    }

    public static void WriteAllBytes(string path, byte[] contents)
    {
        var tmp = path + ".tmp";
        File.WriteAllBytes(tmp, contents);
        File.Move(tmp, path, overwrite: true);
    }
}
