using System.Diagnostics;
using System.Runtime.InteropServices;
using RickSSH.Host;

namespace RickSSH.Desktop;

/// <summary>
/// The system clipboard through the tools every desktop already has: pbcopy/pbpaste and
/// JavaScript-for-Automation on macOS; wl-clipboard (Wayland) or xclip (X11) on Linux.
/// Text, file lists (copied in Finder / Files) and screenshots are supported.
/// </summary>
internal static class OsClipboard
{
    private static bool Mac => RuntimeInformation.IsOSPlatform(OSPlatform.OSX);
    private static bool Win => RuntimeInformation.IsOSPlatform(OSPlatform.Windows);
    private static bool Wayland => !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("WAYLAND_DISPLAY"));

    public static ClipboardContent Read(string tempDir)
    {
        if (Mac)
        {
            var files = Run("osascript", ["-l", "JavaScript", "-e",
                "ObjC.import('AppKit'); var u = $.NSPasteboard.generalPasteboard.readObjectsForClassesOptions($([$.NSURL]), $()); var r = []; for (var i = 0; i < u.count; i++) { if (u.objectAtIndex(i).isFileURL) r.push(u.objectAtIndex(i).path.js); } r.join('\\n')"]);
            var list = Lines(files);
            if (list.Count > 0)
            {
                return new ClipboardContent("files", null, list);
            }

            var png = Path.Combine(tempDir, $"clipboard-{DateTime.Now:yyyyMMdd-HHmmss}.png");
            Directory.CreateDirectory(tempDir);
            var saved = Run("osascript", ["-l", "JavaScript", "-e",
                $"ObjC.import('AppKit'); var d = $.NSPasteboard.generalPasteboard.dataForType($.NSPasteboardTypePNG); d.isNil() ? '' : (d.writeToFileAtomically('{png}', true), 'ok')"]);
            if (saved?.Trim() == "ok" && File.Exists(png))
            {
                return new ClipboardContent("files", null, [png]);
            }

            var text = Run("pbpaste", []);
            return string.IsNullOrEmpty(text) ? new ClipboardContent("empty", null, []) : new ClipboardContent("text", text, []);
        }

        if (Win)
        {
            var text = Run("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"]);
            return string.IsNullOrEmpty(text) ? new ClipboardContent("empty", null, []) : new ClipboardContent("text", text, []);
        }

        // Linux: ask which formats are on offer, then fetch the best one.
        var types = Wayland ? Run("wl-paste", ["--list-types"]) : Run("xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"]);
        var offered = Lines(types);
        if (offered.Contains("text/uri-list") || offered.Contains("x-special/gnome-copied-files"))
        {
            var type = offered.Contains("text/uri-list") ? "text/uri-list" : "x-special/gnome-copied-files";
            var raw = Wayland ? Run("wl-paste", ["--no-newline", "--type", type]) : Run("xclip", ["-selection", "clipboard", "-t", type, "-o"]);
            var paths = Lines(raw).Where(l => l.StartsWith("file://", StringComparison.Ordinal))
                .Select(l => Uri.UnescapeDataString(new Uri(l).AbsolutePath)).ToList();
            if (paths.Count > 0)
            {
                return new ClipboardContent("files", null, paths);
            }
        }

        if (offered.Contains("image/png") && !offered.Any(t => t.StartsWith("text/plain", StringComparison.Ordinal)))
        {
            Directory.CreateDirectory(tempDir);
            var png = Path.Combine(tempDir, $"clipboard-{DateTime.Now:yyyyMMdd-HHmmss}.png");
            if (RunToFile(Wayland ? "wl-paste" : "xclip", Wayland ? ["--type", "image/png"] : ["-selection", "clipboard", "-t", "image/png", "-o"], png))
            {
                return new ClipboardContent("files", null, [png]);
            }
        }

        var txt = Wayland ? Run("wl-paste", ["--no-newline"]) : Run("xclip", ["-selection", "clipboard", "-o"]);
        return string.IsNullOrEmpty(txt) ? new ClipboardContent("empty", null, []) : new ClipboardContent("text", txt, []);
    }

    public static void WriteText(string text)
    {
        if (Mac)
        {
            Run("pbcopy", [], text);
        }
        else if (Win)
        {
            Run("powershell", ["-NoProfile", "-Command", "$input | Set-Clipboard"], text);
        }
        else if (Wayland)
        {
            Run("wl-copy", [], text);
        }
        else
        {
            Run("xclip", ["-selection", "clipboard", "-i"], text);
        }
    }

    public static void WriteFiles(IReadOnlyList<string> paths)
    {
        if (Mac)
        {
            var arr = string.Join(",", paths.Select(p => "$.NSURL.fileURLWithPath('" + p.Replace("\\", "\\\\").Replace("'", "\\'") + "')"));
            Run("osascript", ["-l", "JavaScript", "-e", $"ObjC.import('AppKit'); var pb = $.NSPasteboard.generalPasteboard; pb.clearContents; pb.writeObjects($([{arr}])); ''"]);
            return;
        }

        var uris = string.Join("\r\n", paths.Select(p => new Uri(p).AbsoluteUri));
        if (Wayland)
        {
            Run("wl-copy", ["--type", "text/uri-list"], uris);
        }
        else
        {
            Run("xclip", ["-selection", "clipboard", "-t", "text/uri-list", "-i"], uris);
        }
    }

    private static List<string> Lines(string? s) =>
        string.IsNullOrEmpty(s) ? [] : s.Split('\n').Select(l => l.Trim('\r', ' ')).Where(l => l.Length > 0 && !l.StartsWith('#')).ToList();

    /// <summary>Runs a tool; returns stdout, or null when the tool is missing or fails.</summary>
    private static string? Run(string file, string[] args, string? stdin = null)
    {
        try
        {
            var psi = new ProcessStartInfo(file) { RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = stdin is not null, UseShellExecute = false };
            foreach (var a in args)
            {
                psi.ArgumentList.Add(a);
            }

            using var p = Process.Start(psi)!;
            if (stdin is not null)
            {
                p.StandardInput.Write(stdin);
                p.StandardInput.Close();
            }

            var output = p.StandardOutput.ReadToEndAsync();
            // wl-copy/xclip keep serving the clipboard in the background; don't wait for them.
            if (!p.WaitForExit(stdin is null ? 3000 : 300) && stdin is null)
            {
                p.Kill();
                return null;
            }

            return output.Wait(1000) && (p.HasExited ? p.ExitCode == 0 : true) ? output.Result : null;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return null; // tool not installed
        }
    }

    private static bool RunToFile(string file, string[] args, string path)
    {
        try
        {
            var psi = new ProcessStartInfo(file) { RedirectStandardOutput = true, UseShellExecute = false };
            foreach (var a in args)
            {
                psi.ArgumentList.Add(a);
            }

            using var p = Process.Start(psi)!;
            using (var fs = File.Create(path))
            {
                p.StandardOutput.BaseStream.CopyTo(fs);
            }

            p.WaitForExit(3000);
            return p.ExitCode == 0 && new FileInfo(path).Length > 0;
        }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or IOException)
        {
            return false;
        }
    }
}
