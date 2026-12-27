using System.Diagnostics;
using Microsoft.Web.WebView2.Core;
using RickSSH.App.Win32;
using RickSSH.Host;

namespace RickSSH.App.Services;

/// <summary>Windows host: WebView2 for the UI, the native message loop, Win32 clipboard and dialogs.</summary>
internal sealed class Win32Platform(UiDispatcher ui, CoreWebView2 web, Action<bool> setDark) : IHostPlatform
{
    public string OsName => "windows";

    public bool IsUiThread => ui.IsUiThread;

    public void PostString(string frame) => web.PostWebMessageAsString(frame);

    public void PostJson(string json) => web.PostWebMessageAsJson(json);

    public void RunOnUi(Action action, bool urgent = false) => ui.Post(action, urgent);

    public void RunOnUiLater(Action action) => ui.PostBackground(action);

    public async Task<ClipboardContent> ReadClipboardAsync(string tempDir)
    {
        var (content, screenshot) = await ui.InvokeAsync(ClipboardService.Read);
        // Packing a 4K screenshot as PNG takes a while: not on the UI thread, where typing would wait for it.
        return screenshot is null ? content : await Task.Run(() => ClipboardService.SaveScreenshot(screenshot, tempDir));
    }

    public Task WriteClipboardTextAsync(string text) => ui.InvokeAsync(() =>
    {
        ClipboardService.WriteText(text);
        return true;
    });

    public Task WriteClipboardFilesAsync(IReadOnlyList<string> paths) => ui.InvokeAsync(() =>
    {
        ClipboardService.WriteFiles(paths);
        return true;
    });

    public Task<string[]> OpenFilesAsync(string title, bool multiSelect, FileFilter? filter = null) =>
        ui.InvokeAsync(() => FileDialogs.Open(AppWindow.Handle, title, multiSelect, folders: false, filter));

    public Task<string?> OpenFolderAsync(string title) =>
        ui.InvokeAsync(() => FileDialogs.Open(AppWindow.Handle, title, multiSelect: false, folders: true, null).FirstOrDefault());

    public Task<string?> SaveFileAsync(string title, string defaultName, FileFilter? filter = null) =>
        ui.InvokeAsync(() => FileDialogs.Save(AppWindow.Handle, title, defaultName, filter));

    public void SetDarkTitleBar(bool dark) => ui.Post(() => setDark(dark));

    public void Notify(string title, string text) => ui.Post(AppWindow.Flash);

    public void Activate() => ui.Post(AppWindow.BringToFront);

    public void OpenExternal(Uri url) => Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
}
