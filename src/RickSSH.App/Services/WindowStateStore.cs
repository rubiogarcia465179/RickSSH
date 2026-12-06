using System.Text.Json;
using RickSSH.App.Win32;

namespace RickSSH.App.Services;

/// <summary>The window's last size and position (in pixels), restored only if still on a screen.</summary>
internal static class WindowStateStore
{
    private sealed record State(int X, int Y, int W, int H, bool Max);

    /// <summary>Places and shows the window. False when there is nothing (valid) to restore.</summary>
    public static bool Restore(IntPtr hwnd, string path)
    {
        try
        {
            if (!File.Exists(path) || JsonSerializer.Deserialize<State>(File.ReadAllText(path)) is not { W: > 0, H: > 0 } s)
            {
                return false;
            }

            var rect = new Native.RECT { Left = s.X, Top = s.Y, Right = s.X + s.W, Bottom = s.Y + s.H };
            if (Native.MonitorFromRect(rect, Native.MONITOR_DEFAULTTONULL) == IntPtr.Zero)
            {
                return false; // that monitor is gone
            }

            var p = new Native.WINDOWPLACEMENT
            {
                length = System.Runtime.InteropServices.Marshal.SizeOf<Native.WINDOWPLACEMENT>(),
                showCmd = s.Max ? Native.SW_SHOWMAXIMIZED : Native.SW_SHOWNORMAL,
                normalPosition = rect,
            };
            return Native.SetWindowPlacement(hwnd, p);
        }
        catch (Exception ex) when (ex is IOException or JsonException)
        {
            return false;
        }
    }

    public static void Save(IntPtr hwnd, string path)
    {
        var p = new Native.WINDOWPLACEMENT { length = System.Runtime.InteropServices.Marshal.SizeOf<Native.WINDOWPLACEMENT>() };
        if (!Native.GetWindowPlacement(hwnd, ref p))
        {
            return;
        }

        var r = p.normalPosition; // flags 2 = WPF_RESTORETOMAXIMIZED (closed while minimized from maximized)
        try
        {
            File.WriteAllText(path, JsonSerializer.Serialize(new State(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, p.showCmd == Native.SW_SHOWMAXIMIZED || (p.showCmd == Native.SW_SHOWMINIMIZED && (p.flags & 2) != 0))));
        }
        catch (IOException)
        {
        }
    }
}
