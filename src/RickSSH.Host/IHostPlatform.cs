namespace RickSSH.Host;

public sealed record ClipboardContent(string Kind, string? Text, IReadOnlyList<string> Files);

public sealed record FileFilter(string Name, string[] Extensions);

/// <summary>
/// What a native host provides. Every member may be called from any thread; implementations
/// marshal to their UI thread themselves.
/// </summary>
public interface IHostPlatform
{
    /// <summary>Hot-path frame (terminal output). Called on the UI thread.</summary>
    void PostString(string frame);

    /// <summary>A JSON message. Called on the UI thread.</summary>
    void PostJson(string json);

    bool IsUiThread { get; }

    /// <summary>Queues work on the UI thread. <paramref name="urgent"/> = before other queued work.</summary>
    void RunOnUi(Action action, bool urgent = false);

    /// <summary>Like <see cref="RunOnUi"/>, but after already-queued output.</summary>
    void RunOnUiLater(Action action);

    Task<ClipboardContent> ReadClipboardAsync(string tempDir);

    Task WriteClipboardTextAsync(string text);

    Task WriteClipboardFilesAsync(IReadOnlyList<string> paths);

    Task<string[]> OpenFilesAsync(string title, bool multiSelect, FileFilter? filter = null);

    Task<string?> OpenFolderAsync(string title);

    Task<string?> SaveFileAsync(string title, string defaultName, FileFilter? filter = null);

    void OpenExternal(Uri url);

    /// <summary>Matches the window's title bar to the app theme (light or dark), where the OS allows it.</summary>
    void SetDarkTitleBar(bool dark) { }

    /// <summary>
    /// A terminal needs you while the app is in the background. On Windows the taskbar button
    /// flashes (the page shows the notification itself); elsewhere the desktop shows it.
    /// </summary>
    void Notify(string title, string text) { }

    /// <summary>Brings the window to the front (a notification was clicked).</summary>
    void Activate() { }

    /// <summary>"windows", "linux" or "macos": the UI adapts shortcuts and labels.</summary>
    string OsName { get; }
}
