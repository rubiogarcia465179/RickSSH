using System.Diagnostics;
using System.Runtime.InteropServices;
using Photino.NET;
using RickSSH.Host;

namespace RickSSH.Desktop;

/// <summary>Linux/macOS host: Photino window (WebKitGTK / WKWebView), OS clipboard tools, native dialogs.</summary>
internal sealed class PhotinoPlatform(PhotinoWindow window) : IHostPlatform
{
    private int _uiThread = Environment.CurrentManagedThreadId;

    public string OsName =>
        RuntimeInformation.IsOSPlatform(OSPlatform.OSX) ? "macos" : RuntimeInformation.IsOSPlatform(OSPlatform.Windows) ? "windows" : "linux";

    public void CaptureUiThread() => _uiThread = Environment.CurrentManagedThreadId;

    public bool IsUiThread => Environment.CurrentManagedThreadId == _uiThread;

    // Photino carries strings only. Output frames start with \u0001, JSON with '{'; the UI tells them apart.
    public void PostString(string frame) => window.SendWebMessage(frame);

    public void PostJson(string json) => window.SendWebMessage(json);

    public void RunOnUi(Action action, bool urgent = false)
    {
        // PhotinoWindow.Invoke waits for the UI thread; hop off the caller's thread first so
        // terminal reader threads never block on it.
        if (IsUiThread)
        {
            action();
        }
        else
        {
            ThreadPool.UnsafeQueueUserWorkItem(_ => window.Invoke(action), null);
        }
    }

    public void RunOnUiLater(Action action) => ThreadPool.UnsafeQueueUserWorkItem(_ => window.Invoke(action), null);

    public Task<ClipboardContent> ReadClipboardAsync(string tempDir) => Task.Run(() => OsClipboard.Read(tempDir));

    public Task WriteClipboardTextAsync(string text) => Task.Run(() => OsClipboard.WriteText(text));

    public Task WriteClipboardFilesAsync(IReadOnlyList<string> paths) => Task.Run(() => OsClipboard.WriteFiles(paths));

    public async Task<string[]> OpenFilesAsync(string title, bool multiSelect, FileFilter? filter = null) =>
        (await window.ShowOpenFileAsync(title, null, multiSelect, Filters(filter))) ?? [];

    public async Task<string?> OpenFolderAsync(string title) =>
        (await window.ShowOpenFolderAsync(title, null, false))?.FirstOrDefault();

    public async Task<string?> SaveFileAsync(string title, string defaultName, FileFilter? filter = null)
    {
        var path = await window.ShowSaveFileAsync(title, defaultName, Filters(filter));
        return string.IsNullOrEmpty(path) ? null : path;
    }

    public void OpenExternal(Uri url)
    {
        var opener = OsName switch { "macos" => "open", "linux" => "xdg-open", _ => null };
        Process.Start(opener is null
            ? new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }
            : new ProcessStartInfo(opener, url.AbsoluteUri) { UseShellExecute = false });
    }

    public void Notify(string title, string text)
    {
        // The texts are arguments, never part of a script: a server can choose them.
        string[]? command = OsName switch
        {
            "linux" => ["notify-send", "--app-name=RickSSH", "--", title, text.Replace("&", "&amp;").Replace("<", "&lt;")],
            "macos" => ["osascript", "-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, text],
            _ => null,
        };
        if (command is null)
        {
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo(command[0], command[1..]) { UseShellExecute = false })?.Dispose();
        }
        catch (System.ComponentModel.Win32Exception)
        {
            // notify-send is not installed.
        }
    }

    private static (string Name, string[] Extensions)[] Filters(FileFilter? f) =>
        f is null ? [("All files", ["*.*"])] : [(f.Name, f.Extensions.Select(e => "*." + e).ToArray()), ("All files", ["*.*"])];
}
