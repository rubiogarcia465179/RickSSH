using System.Runtime.Versioning;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace RickSSH.Core.Local;

/// <summary>A shell of this computer. The key ("pwsh", "wsl:Ubuntu") is all a session stores.</summary>
public sealed record LocalShell(string Key, string Name)
{
    internal string CommandLine { get; init; } = "";
}

/// <summary>
/// The shells installed on this Windows PC. A session only names one of these, never a command, so
/// an imported or synced session can't make RickSSH start another program.
/// </summary>
public static partial class LocalShells
{
    public static IReadOnlyList<LocalShell> List() => OperatingSystem.IsWindows() ? Find() : [];

    public static LocalShell Get(string key) =>
        List().FirstOrDefault(s => s.Key == key) ?? throw new InvalidOperationException("That shell is not installed on this computer.");

    [SupportedOSPlatform("windows")]
    private static List<LocalShell> Find()
    {
        var list = new List<LocalShell>();
        var system = Environment.GetFolderPath(Environment.SpecialFolder.System);

        void Add(string key, string name, string arguments, params string[] candidates)
        {
            if (candidates.FirstOrDefault(File.Exists) is { } exe)
            {
                list.Add(new LocalShell(key, name) { CommandLine = $"\"{exe}\"{arguments}" });
            }
        }

        Add("pwsh", "PowerShell 7", " -NoLogo",
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "PowerShell", "7", "pwsh.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WindowsApps", "pwsh.exe"));
        Add("powershell", "Windows PowerShell", " -NoLogo", Path.Combine(system, "WindowsPowerShell", "v1.0", "powershell.exe"));
        Add("cmd", "Command Prompt", "", Path.Combine(system, "cmd.exe"));
        foreach (var distro in Distros())
        {
            Add("wsl:" + distro, $"{distro} (WSL)", $" -d {distro} --cd ~", Path.Combine(system, "wsl.exe"));
        }

        return list;
    }

    /// <summary>From the registry: running wsl.exe to ask would take a second and start its service.</summary>
    [SupportedOSPlatform("windows")]
    private static List<string> Distros()
    {
        var names = new List<string>();
        try
        {
            using var lxss = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Lxss");
            foreach (var id in lxss?.GetSubKeyNames() ?? [])
            {
                using var k = lxss!.OpenSubKey(id);
                if (k?.GetValue("DistributionName") is string name && IsUsable(name))
                {
                    names.Add(name);
                }
            }
        }
        catch (Exception ex) when (ex is System.Security.SecurityException or UnauthorizedAccessException or IOException)
        {
        }

        names.Sort(StringComparer.OrdinalIgnoreCase);
        return names;
    }

    /// <summary>
    /// Docker's own distros have no shell to use. The name goes into a command line without quotes, which
    /// wsl.exe would take as part of the name: so no spaces or anything special.
    /// </summary>
    internal static bool IsUsable(string distro) =>
        DistroName().IsMatch(distro) && !distro.StartsWith("docker-desktop", StringComparison.OrdinalIgnoreCase);

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._-]*\z")]
    private static partial Regex DistroName();
}
