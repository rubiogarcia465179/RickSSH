using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using RickSSH.App.Services;
using RickSSH.Core;
using RickSSH.Core.Security;
using RickSSH.Host;

namespace RickSSH.App.Win32;

/// <summary>The main window: a plain Win32 window whose whole client area is the WebView2 page.</summary>
internal sealed class AppWindow
{
    private const string Origin = "https://rickssh.local/";
    private const string ClassName = "RickSSH.Window";
    private static readonly Color Dark = Color.FromArgb(0x0F, 0x11, 0x15);
    private static readonly Color Light = Color.FromArgb(0xF5, 0xF6, 0xF8);

    private readonly UiDispatcher _ui;
    private readonly AppPaths _paths = AppPaths.Default();
    private readonly Task<AppServices> _services;
    private readonly Task<CoreWebView2Environment> _webEnv;
    private readonly Native.WndProc _wndProc; // kept alive: Windows calls it
    private CoreWebView2Controller? _controller;
    private BridgeCore? _bridge;

    /// <summary>The window handle (dialogs and message boxes are owned by it).</summary>
    public static IntPtr Handle { get; private set; }

    public AppWindow(UiDispatcher ui)
    {
        _ui = ui;
        _wndProc = WndProc;
        // Sessions, vault and known hosts load while Edge starts; the JSON serializer warms up too.
        _services = Task.Run(() =>
        {
            var services = AppServices.Load(_paths, new DpapiProtector());
            BridgeCore.WarmUp(services);
            return services;
        });
        _webEnv = CoreWebView2Environment.CreateAsync(null, _paths.WebViewData, new CoreWebView2EnvironmentOptions
        {
            // The UI is local files only: no Edge extras, no background networking (component
            // updates, pings), the network service inside the browser process (one process less),
            // and terminals keep rendering at full speed when the window is behind others.
            AdditionalBrowserArguments = "--disable-features=msSmartScreenProtection,msWebOOUI,CalculateNativeWinOcclusion,SpareRendererForSitePerProcess" +
                                         " --enable-features=NetworkServiceInProcess2,NetworkServiceInProcess" +
                                         " --disable-background-networking --disable-component-update --no-pings --disable-domain-reliability" +
                                         " --disable-background-timer-throttling --disable-renderer-backgrounding",
        });
    }

    public void Create()
    {
        var instance = Native.GetModuleHandle(null);
        var icon = ExtractIcon();
        var wc = new Native.WNDCLASSEX
        {
            cbSize = Marshal.SizeOf<Native.WNDCLASSEX>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_wndProc),
            hInstance = instance,
            hIcon = icon,
            hIconSm = icon,
            hCursor = Native.LoadCursor(IntPtr.Zero, 32512), // IDC_ARROW
            hbrBackground = Native.CreateSolidBrush(0x15110F), // #0F1115 (BGR)
            lpszClassName = Marshal.StringToHGlobalUni(ClassName), // kept: the class lives as long as the app
        };
        Native.RegisterClassEx(ref wc);
        Handle = Native.CreateWindowEx(0, ClassName, "RickSSH", Native.WS_OVERLAPPEDWINDOW | Native.WS_CLIPCHILDREN,
            Native.CW_USEDEFAULT, Native.CW_USEDEFAULT, 1400, 860, IntPtr.Zero, IntPtr.Zero, instance, IntPtr.Zero);
        _ui.Attach(Handle);
        DarkTitleBar(true);
        if (!WindowStateStore.Restore(Handle, _paths.WindowState))
        {
            var dpi = Native.GetDpiForWindow(Handle) / 96.0;
            Native.SetWindowPos(Handle, IntPtr.Zero, 0, 0, (int)(1400 * dpi), (int)(860 * dpi), 0x0002 /* NOMOVE */ | Native.SWP_NOZORDER);
            Native.ShowWindow(Handle, Native.SW_SHOWNORMAL);
        }

        _ = StartAsync();
    }

    private async Task StartAsync()
    {
        try
        {
            var env = await _webEnv;
            _controller = await env.CreateCoreWebView2ControllerAsync(Handle);
            _controller.DefaultBackgroundColor = Dark;
            _controller.AllowExternalDrop = true;
            Resize();
            _controller.MoveFocus(CoreWebView2MoveFocusReason.Programmatic);
            var core = _controller.CoreWebView2;

            var s = core.Settings;
            s.AreDefaultContextMenusEnabled = false;
            s.AreBrowserAcceleratorKeysEnabled = false; // Ctrl+F/R/P belong to the terminal, not the browser
            s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;
            s.IsSwipeNavigationEnabled = false;
            s.AreDevToolsEnabled = Debugger.IsAttached || Environment.GetEnvironmentVariable("RICKSSH_DEVTOOLS") == "1";

            var www = Path.Combine(AppContext.BaseDirectory, "wwwroot");
            core.SetVirtualHostNameToFolderMapping("rickssh.local", www, CoreWebView2HostResourceAccessKind.Deny);

            // Never navigate away from the app; links open in the default browser.
            core.NavigationStarting += (_, e) =>
            {
                if (!e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                    _bridge?.OpenExternal(e.Uri);
                }
            };
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                _bridge?.OpenExternal(e.Uri);
            };

            // Notifications ("this terminal needs you") are the only permission the page ever gets.
            core.PermissionRequested += (_, e) => e.State = e.PermissionKind == CoreWebView2PermissionKind.Notifications && e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)
                ? CoreWebView2PermissionState.Allow
                : CoreWebView2PermissionState.Deny;

            var services = await _services;
            _bridge = new BridgeCore(new Win32Platform(_ui, core, DarkTitleBar), _paths, services);
            core.WebMessageReceived += (_, e) =>
            {
                try
                {
                    string msg;
                    try
                    {
                        msg = e.TryGetWebMessageAsString();
                    }
                    catch (ArgumentException)
                    {
                        return; // the UI only ever posts strings
                    }

                    // Files dropped from Explorer arrive with their real paths (WebView2 only).
                    var dropped = e.AdditionalObjects?.OfType<CoreWebView2File>().Select(f => f.Path).ToList();
                    _bridge.OnMessage(msg, dropped);
                }
                catch (Exception ex)
                {
                    Program.ShowError(ex);
                }
            };
            core.Navigate(Origin + "index.html");
        }
        catch (Exception ex)
        {
            Native.MessageBox(Handle, "RickSSH needs Microsoft Edge WebView2.\n\n" + ex.Message, "RickSSH", Native.MB_ICONWARNING);
            Native.DestroyWindow(Handle);
        }
    }

    /// <summary>Title bar and the colour shown before the page paints, matched to the app theme.</summary>
    private void DarkTitleBar(bool dark)
    {
        var on = dark ? 1 : 0;
        _ = Native.DwmSetWindowAttribute(Handle, 20 /* DWMWA_USE_IMMERSIVE_DARK_MODE */, ref on, sizeof(int));
        if (_controller is not null)
        {
            _controller.DefaultBackgroundColor = dark ? Dark : Light;
        }
    }

    /// <summary>Flashes the taskbar button until the window is used.</summary>
    public static void Flash()
    {
        var info = new Native.FLASHWINFO { cbSize = (uint)Marshal.SizeOf<Native.FLASHWINFO>(), hwnd = Handle, dwFlags = Native.FLASHW_TRAY | Native.FLASHW_TIMERNOFG };
        Native.FlashWindowEx(in info);
    }

    public static void BringToFront()
    {
        if (Native.IsIconic(Handle))
        {
            Native.ShowWindow(Handle, Native.SW_RESTORE);
        }

        Native.SetForegroundWindow(Handle);
    }

    private void Resize()
    {
        if (_controller is not null && Native.GetClientRect(Handle, out var r))
        {
            _controller.Bounds = new Rectangle(0, 0, r.Right - r.Left, r.Bottom - r.Top);
        }
    }

    private IntPtr WndProc(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam)
    {
        try
        {
            switch (msg)
            {
                case Native.WM_TIMER when wParam == 1:
                case Native.WM_APP + 1:
                    _ui.HandleMessage(msg);
                    return 0;
                case Native.WM_SIZE:
                    if (_controller is not null)
                    {
                        // Minimized: nothing to draw, and Edge can give memory back meanwhile.
                        var minimized = (int)wParam == Native.SIZE_MINIMIZED;
                        _controller.IsVisible = !minimized;
                        _controller.CoreWebView2.MemoryUsageTargetLevel = minimized ? CoreWebView2MemoryUsageTargetLevel.Low : CoreWebView2MemoryUsageTargetLevel.Normal;
                        if (!minimized)
                        {
                            Resize();
                        }
                    }

                    return 0;
                case Native.WM_MOVE:
                    _controller?.NotifyParentWindowPositionChanged();
                    return 0;
                case Native.WM_SETFOCUS:
                    _controller?.MoveFocus(CoreWebView2MoveFocusReason.Programmatic);
                    return 0;
                case Native.WM_GETMINMAXINFO:
                {
                    var dpi = Native.GetDpiForWindow(hwnd) / 96.0;
                    var info = Marshal.PtrToStructure<Native.MINMAXINFO>(lParam);
                    info.MinTrackSize = new Native.POINT { X = (int)(720 * dpi), Y = (int)(420 * dpi) };
                    Marshal.StructureToPtr(info, lParam, false);
                    return 0;
                }

                case Native.WM_DPICHANGED:
                {
                    var r = Marshal.PtrToStructure<Native.RECT>(lParam);
                    Native.SetWindowPos(hwnd, IntPtr.Zero, r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
                    return 0;
                }

                case Native.WM_CLOSE:
                    WindowStateStore.Save(hwnd, _paths.WindowState);
                    _bridge?.Dispose();
                    // Forget the controller first: destroying the window still sends size and focus messages.
                    var controller = _controller;
                    _controller = null;
                    controller?.Close();
                    Native.DestroyWindow(hwnd);
                    return 0;
                case Native.WM_DESTROY:
                    Native.PostQuitMessage(0);
                    return 0;
            }
        }
        catch (Exception ex)
        {
            Program.ShowError(ex);
        }

        return Native.DefWindowProc(hwnd, msg, wParam, lParam);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern uint ExtractIconEx(string file, int index, out IntPtr large, out IntPtr small, uint count);

    private static IntPtr ExtractIcon()
    {
        var exe = Environment.ProcessPath ?? "";
        return ExtractIconEx(exe, 0, out var large, out _, 1) > 0 ? large : IntPtr.Zero;
    }
}
