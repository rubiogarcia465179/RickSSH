using RickSSH.Core.Profiles;

namespace RickSSH.Core.Import;

/// <summary>
/// Reads MobaXterm's saved sessions from MobaXterm.ini (read only) and keeps its folder structure. Imports SSH sessions
/// with their name, host, port, username, private key and startup command. Passwords aren't imported: MobaXterm
/// protects them with its own master password. Other session types, such as VNC or RDP, are counted as skipped.
/// </summary>
public static class MobaXtermImporter
{
    /// <summary>A session and its MobaXterm folder path, such as "Work\Servers", or null for the top level.</summary>
    public sealed record Entry(SessionProfile Session, string? Folder);

    public sealed record Result(List<Entry> Sessions, int Skipped);

    private const string SshType = "109";

    /// <summary>The newest MobaXterm.ini in the usual places, or null.</summary>
    public static string? FindSettingsFile()
    {
        var candidates = new[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MobaXterm", "MobaXterm.ini"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "MobaXterm", "MobaXterm.ini"),
        };
        return candidates.Where(File.Exists).OrderByDescending(File.GetLastWriteTimeUtc).FirstOrDefault();
    }

    public static Result Parse(string text, string? profileDir = null)
    {
        profileDir ??= Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var sessions = new List<Entry>();
        var skipped = 0;
        var inBookmarks = false;
        string? folder = null;

        foreach (var raw in text.Split('\n'))
        {
            var line = raw.TrimEnd('\r');
            if (line.StartsWith('['))
            {
                var section = line.Trim().Trim('[', ']');
                inBookmarks = section == "Bookmarks" || section.StartsWith("Bookmarks_", StringComparison.Ordinal);
                folder = null;
                continue;
            }

            var eq = line.IndexOf('=');
            if (!inBookmarks || eq <= 0)
            {
                continue;
            }

            var key = line[..eq];
            var value = line[(eq + 1)..];
            if (key == "SubRep")
            {
                folder = value.Trim().Length == 0 ? null : value.Trim();
                continue;
            }

            if (key == "ImgNum")
            {
                continue;
            }

            // A session is "#type#icon%field1%field2...", then more "#" parts for terminal settings.
            var parts = value.Split('#');
            if (parts.Length < 3 || parts[1].Trim() != SshType)
            {
                skipped++;
                continue;
            }

            var f = parts[2].Split('%');
            string Field(int i) => i < f.Length ? f[i].Trim() : "";
            var host = Field(1);
            if (host.Length == 0)
            {
                skipped++;
                continue;
            }

            var profile = new SessionProfile
            {
                Name = key.Trim(),
                Host = host,
                Port = int.TryParse(Field(2), out var port) && port is > 0 and < 65536 ? port : 22,
                Username = Field(3),
                Notes = "Imported from MobaXterm.",
            };

            var startup = Field(7);
            if (startup.Length > 0 && startup != "0" && startup != "-1")
            {
                profile.Advanced.StartupCommand = startup;
            }

            var keyPath = f.Select(x => x.Trim()).FirstOrDefault(LooksLikeKeyFile);
            if (keyPath is not null)
            {
                var full = Expand(keyPath, profileDir);
                if (File.Exists(full))
                {
                    profile.PrivateKeyPath = full;
                }
                else
                {
                    profile.Notes += $" MobaXterm used the key {full}, which wasn't found.";
                }
            }

            if (profile.Username.Length == 0)
            {
                profile.Notes += " MobaXterm had no username for it, so add one before connecting.";
            }

            sessions.Add(new Entry(profile, folder));
        }

        return new Result(sessions, skipped);
    }

    private static bool LooksLikeKeyFile(string s)
    {
        if (s.Length == 0 || !(s.Contains('\\') || s.Contains('/')))
        {
            return false;
        }

        var name = s[(Math.Max(s.LastIndexOf('\\'), s.LastIndexOf('/')) + 1)..];
        return name.EndsWith(".pem", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".ppk", StringComparison.OrdinalIgnoreCase)
            || name.EndsWith(".key", StringComparison.OrdinalIgnoreCase)
            || name.StartsWith("id_", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>MobaXterm writes some paths relative to placeholders.</summary>
    private static string Expand(string path, string profileDir)
    {
        var expanded = path
            .Replace("_ProfileDir_", profileDir, StringComparison.OrdinalIgnoreCase)
            .Replace("_MyDocuments_", Path.Combine(profileDir, "Documents"), StringComparison.OrdinalIgnoreCase)
            .Replace("_CurrentDrive_", Path.GetPathRoot(profileDir)?.TrimEnd('\\', '/') ?? "", StringComparison.OrdinalIgnoreCase);
        return Path.DirectorySeparatorChar == '\\' ? expanded.Replace('/', '\\') : expanded.Replace('\\', '/');
    }
}
