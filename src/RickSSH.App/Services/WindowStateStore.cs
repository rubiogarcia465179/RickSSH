using System.IO;
using System.Text.Json;
using System.Windows;

namespace RickSSH.App.Services;

internal static class WindowStateStore
{
    private sealed record State(double Left, double Top, double Width, double Height, bool Maximized);

    public static void Restore(Window w, string path)
    {
        try
        {
            if (!File.Exists(path) || JsonSerializer.Deserialize<State>(File.ReadAllText(path)) is not { } s)
            {
                return;
            }

            // Only restore a position that is still on a screen (monitors change).
            var visible = s.Left + 100 < SystemParameters.VirtualScreenLeft + SystemParameters.VirtualScreenWidth
                          && s.Top + 50 < SystemParameters.VirtualScreenTop + SystemParameters.VirtualScreenHeight
                          && s.Left + s.Width > SystemParameters.VirtualScreenLeft + 100
                          && s.Top > SystemParameters.VirtualScreenTop - 10;
            if (visible)
            {
                w.WindowStartupLocation = WindowStartupLocation.Manual;
                (w.Left, w.Top, w.Width, w.Height) = (s.Left, s.Top, s.Width, s.Height);
            }

            if (s.Maximized)
            {
                w.WindowState = WindowState.Maximized;
            }
        }
        catch (Exception ex) when (ex is IOException or JsonException)
        {
        }
    }

    public static void Save(Window w, string path)
    {
        var b = w.RestoreBounds;
        var s = new State(b.Left, b.Top, b.Width, b.Height, w.WindowState == WindowState.Maximized);
        try
        {
            File.WriteAllText(path, JsonSerializer.Serialize(s));
        }
        catch (IOException)
        {
        }
    }
}
