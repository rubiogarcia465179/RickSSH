using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Media.Imaging;
using RickSSH.Host;

namespace RickSSH.App.Services;

/// <summary>
/// The Windows clipboard, read on the UI (STA) thread. Another app can hold the clipboard open
/// for a moment, so every call retries briefly instead of failing the paste.
/// </summary>
internal static class ClipboardService
{
    public static ClipboardContent Read(string tempDir)
    {
        return Retry(() =>
        {
            if (Clipboard.ContainsFileDropList())
            {
                return new ClipboardContent("files", null, Clipboard.GetFileDropList().Cast<string>().ToList());
            }

            if (Clipboard.ContainsText())
            {
                return new ClipboardContent("text", Clipboard.GetText(), []);
            }

            if (Clipboard.ContainsImage() && Clipboard.GetImage() is { } image)
            {
                // A screenshot on the clipboard becomes a PNG file on the server.
                Directory.CreateDirectory(tempDir);
                var path = Path.Combine(tempDir, $"clipboard-{DateTime.Now:yyyyMMdd-HHmmss}.png");
                using (var fs = File.Create(path))
                {
                    var enc = new PngBitmapEncoder();
                    enc.Frames.Add(BitmapFrame.Create(image));
                    enc.Save(fs);
                }

                return new ClipboardContent("files", null, [path]);
            }

            return new ClipboardContent("empty", null, []);
        });
    }

    public static void WriteText(string text) => Retry(() =>
    {
        Clipboard.SetDataObject(text, copy: true);
        return true;
    });

    public static void WriteFiles(IEnumerable<string> paths) => Retry(() =>
    {
        var list = new System.Collections.Specialized.StringCollection();
        list.AddRange(paths.ToArray());
        Clipboard.SetFileDropList(list);
        return true;
    });

    private static T Retry<T>(Func<T> action)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return action();
            }
            catch (COMException) when (attempt < 10)
            {
                Thread.Sleep(15);
            }
        }
    }
}
