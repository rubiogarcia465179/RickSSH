using RickSSH.App.Win32;

namespace RickSSH.App;

/// <summary>
/// RickSSH for Windows: one native window hosting Edge's WebView2, no UI framework in between
/// (WPF alone kept ~100 MB and ~100 ms of start-up for a window that only frames the page).
/// </summary>
internal static class Program
{
    private static UiDispatcher? _ui;

    [STAThread]
    private static int Main()
    {
        _ui = new UiDispatcher();
        SynchronizationContext.SetSynchronizationContext(new UiDispatcher.Context(_ui));
        AppDomain.CurrentDomain.UnhandledException += (_, e) => ShowError(e.ExceptionObject as Exception);

        var window = new AppWindow(_ui);
        window.Create();
        return RunLoop(_ui);
    }

    /// <summary>
    /// Window messages first (input, WebView2 callbacks), then queued UI work in short slices, then
    /// sleep until either arrives. Nothing runs while there is nothing to do.
    /// </summary>
    private static int RunLoop(UiDispatcher ui)
    {
        var handles = new[] { ui.WakeHandle };
        while (true)
        {
            while (Native.PeekMessage(out var msg, IntPtr.Zero, 0, 0, Native.PM_REMOVE))
            {
                if (msg.message == Native.WM_QUIT)
                {
                    return (int)msg.wParam;
                }

                Native.TranslateMessage(msg);
                Native.DispatchMessage(msg);
            }

            if (ui.RunSlice())
            {
                continue;
            }

            Native.MsgWaitForMultipleObjectsEx(1, handles, uint.MaxValue, Native.QS_ALLINPUT, Native.MWMO_INPUTAVAILABLE);
        }
    }

    /// <summary>Keeps the app (and every other open session) alive; shows what went wrong.</summary>
    public static void ShowError(Exception? ex)
    {
        if (ex is null)
        {
            return;
        }

        Native.MessageBox(AppWindow.Handle, ex.Message, "RickSSH", Native.MB_ICONWARNING);
    }
}
