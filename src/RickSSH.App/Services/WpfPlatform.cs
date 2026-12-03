using System.Diagnostics;
using System.Windows;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Win32;
using RickSSH.Host;

namespace RickSSH.App.Services;

/// <summary>Windows host: WebView2 for the UI, WPF dispatcher, Win32 clipboard and dialogs.</summary>
internal sealed class WpfPlatform(Window window, CoreWebView2 web) : IHostPlatform
{
    private readonly Dispatcher _ui = window.Dispatcher;

    public string OsName => "windows";

    public bool IsUiThread => _ui.CheckAccess();

    public void PostString(string frame) => web.PostWebMessageAsString(frame);

    public void PostJson(string json) => web.PostWebMessageAsJson(json);

    // Input priority = the same level as window messages (which carry WebView2 events such as
    // keystrokes), so queued output and user input take fair turns.
    public void RunOnUi(Action action, bool urgent = false) =>
        _ui.BeginInvoke(urgent ? DispatcherPriority.Send : DispatcherPriority.Input, action);

    public void RunOnUiLater(Action action) => _ui.BeginInvoke(DispatcherPriority.Background, action);

    public Task<ClipboardContent> ReadClipboardAsync(string tempDir) => OnUi(() => ClipboardService.Read(tempDir));

    public Task WriteClipboardTextAsync(string text) => OnUi(() =>
    {
        ClipboardService.WriteText(text);
        return true;
    });

    public Task WriteClipboardFilesAsync(IReadOnlyList<string> paths) => OnUi(() =>
    {
        ClipboardService.WriteFiles(paths);
        return true;
    });

    public Task<string[]> OpenFilesAsync(string title, bool multiSelect, FileFilter? filter = null) => OnUi(() =>
    {
        var d = new OpenFileDialog { Title = title, Multiselect = multiSelect, Filter = ToFilter(filter) };
        return d.ShowDialog(window) == true ? d.FileNames : [];
    });

    public Task<string?> OpenFolderAsync(string title) => OnUi(() =>
    {
        var d = new OpenFolderDialog { Title = title };
        return d.ShowDialog(window) == true ? d.FolderName : null;
    });

    public Task<string?> SaveFileAsync(string title, string defaultName, FileFilter? filter = null) => OnUi(() =>
    {
        var d = new SaveFileDialog { Title = title, FileName = defaultName, Filter = ToFilter(filter) };
        return d.ShowDialog(window) == true ? d.FileName : null;
    });

    public void SetDarkTitleBar(bool dark) => _ui.BeginInvoke(() =>
    {
        NativeMethods.UseDarkTitleBar(new System.Windows.Interop.WindowInteropHelper(window).Handle, dark);
        window.Background = new System.Windows.Media.SolidColorBrush(dark ? System.Windows.Media.Color.FromRgb(0x0F, 0x11, 0x15) : System.Windows.Media.Color.FromRgb(0xF5, 0xF6, 0xF8));
    });

    public void OpenExternal(Uri url) => Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });

    private static string ToFilter(FileFilter? f) =>
        f is null ? "All files|*.*" : $"{f.Name}|{string.Join(';', f.Extensions.Select(e => "*." + e))}|All files|*.*";

    // Clipboard and dialogs need the STA UI thread.
    private Task<T> OnUi<T>(Func<T> work) => _ui.CheckAccess() ? Task.FromResult(work()) : _ui.InvokeAsync(work).Task;
}
