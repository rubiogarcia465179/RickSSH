using System.Diagnostics;
using System.Text;
using System.Text.Json;
using RickSSH.Core.Profiles;

namespace RickSSH.Host;

/// <summary>
/// Opens Visual Studio Code with the Remote-SSH extension on the same server and folder as a
/// terminal. VS Code makes its own SSH connection (with the system OpenSSH client), so
/// RickSSH's vault is not shared with it: keys in ~/.ssh or ssh-agent work silently, otherwise
/// VS Code asks for the password itself.
/// </summary>
public static class VsCodeLauncher
{
    /// <summary>vscode-remote://ssh-remote+AUTHORITY/path</summary>
    public static string FolderUri(SessionProfile p, string folder)
    {
        string authority;
        if (p.Port == 22)
        {
            authority = string.IsNullOrEmpty(p.Username) ? p.Host : $"{p.Username}@{p.Host}";
        }
        else
        {
            // Remote-SSH also accepts a hex-encoded JSON host description, which carries the port.
            var json = JsonSerializer.Serialize(new Dictionary<string, object?>
            {
                ["hostName"] = p.Host,
                ["user"] = string.IsNullOrEmpty(p.Username) ? null : p.Username,
                ["port"] = p.Port,
            }.Where(kv => kv.Value is not null).ToDictionary(kv => kv.Key, kv => kv.Value));
            authority = Convert.ToHexString(Encoding.UTF8.GetBytes(json)).ToLowerInvariant();
        }

        var path = string.Join('/', folder.Split('/').Select(Uri.EscapeDataString));
        if (!path.StartsWith('/'))
        {
            path = "/" + path;
        }

        return $"vscode-remote://ssh-remote+{authority}{path}";
    }

    /// <summary>
    /// Opens a file on this PC in VS Code; without VS Code, in the app the system uses for it.
    /// Returns false in that second case.
    /// </summary>
    public static bool OpenLocalFile(string file, string os, string? customPath = null)
    {
        var exe = customPath is { Length: > 0 } && File.Exists(customPath) ? customPath : Find(os);
        if (exe is null)
        {
            Process.Start(new ProcessStartInfo(file) { UseShellExecute = true });
            return false;
        }

        var psi = new ProcessStartInfo(exe) { UseShellExecute = false };
        if (os == "macos" && exe == "open")
        {
            psi.ArgumentList.Add("-b");
            psi.ArgumentList.Add("com.microsoft.VSCode");
            psi.ArgumentList.Add("--args");
        }

        psi.ArgumentList.Add(file);
        Process.Start(psi);
        return true;
    }

    public static void Open(SessionProfile p, string folder, string os, string? customPath = null)
    {
        if (p.JumpSessionId is not null)
        {
            throw new InvalidOperationException("This session goes through an SSH bridge (jump host). VS Code needs that bridge in your SSH config (ProxyJump) to follow it.");
        }

        var exe = customPath is { Length: > 0 } && File.Exists(customPath) ? customPath : Find(os)
                  ?? throw new InvalidOperationException("Visual Studio Code was not found. Install it (with the Remote - SSH extension), or set its path in Settings.");
        var psi = new ProcessStartInfo(exe) { UseShellExecute = false };
        if (os == "macos" && exe == "open")
        {
            psi.ArgumentList.Add("-b");
            psi.ArgumentList.Add("com.microsoft.VSCode");
            psi.ArgumentList.Add("--args");
        }

        psi.ArgumentList.Add("--folder-uri");
        psi.ArgumentList.Add(FolderUri(p, folder));
        Process.Start(psi);
    }

    /// <summary>The VS Code executable (not the .cmd shim, so no shell quoting is involved).</summary>
    public static string? Find(string os)
    {
        IEnumerable<string> candidates = os switch
        {
            "windows" =>
            [
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Microsoft VS Code", "Code.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft VS Code", "Code.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Microsoft VS Code Insiders", "Code - Insiders.exe"),
            ],
            "macos" =>
            [
                "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"),
                "/usr/local/bin/code",
                "/opt/homebrew/bin/code",
            ],
            _ => ["/usr/bin/code", "/usr/local/bin/code", "/snap/bin/code", "/var/lib/flatpak/exports/bin/com.visualstudio.code"],
        };

        var hit = candidates.FirstOrDefault(File.Exists);
        if (hit is not null)
        {
            return hit;
        }

        // Anything named code on PATH (Windows: the Code.exe next to the bin\code.cmd shim).
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            if (os == "windows" && File.Exists(Path.Combine(dir, "code.cmd")) && File.Exists(Path.Combine(dir, "..", "Code.exe")))
            {
                return Path.GetFullPath(Path.Combine(dir, "..", "Code.exe"));
            }

            if (os != "windows" && File.Exists(Path.Combine(dir, "code")))
            {
                return Path.Combine(dir, "code");
            }
        }

        return os == "macos" && Directory.Exists("/Applications/Visual Studio Code.app") ? "open" : null;
    }
}
