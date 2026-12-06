using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Windows;
using System.Windows.Interop;
using Microsoft.Web.WebView2.Core;
using RickSSH.App.Services;
using RickSSH.Core;
using RickSSH.Core.Security;
using RickSSH.Host;

namespace RickSSH.App;

public partial class MainWindow : Window
{
    private const string Origin = "https://rickssh.local/";
    private readonly AppPaths _paths = AppPaths.Default();
    private readonly Task<AppServices> _services;
    private readonly Task<CoreWebView2Environment> _webEnv;
    private BridgeCore? _bridge;

    public MainWindow()
    {
        // Load sessions, vault and known hosts while WebView2 starts: both take tens of ms.
        _services = Task.Run(() =>
        {
            var services = AppServices.Load(_paths, new DpapiProtector());
            BridgeCore.WarmUp(services);
            return services;
        });
        // Start Edge's browser process now, in parallel with WPF building and showing the window.
        _webEnv = CoreWebView2Environment.CreateAsync(null, _paths.WebViewData, new CoreWebView2EnvironmentOptions
        {
            // The UI is local files only; no need for Edge's extras.
            // Keep terminals rendering at full speed even when the window is behind others.
            AdditionalBrowserArguments = "--disable-features=msSmartScreenProtection,msWebOOUI,CalculateNativeWinOcclusion --disable-background-timer-throttling --disable-renderer-backgrounding",
        });
        InitializeComponent();
        WindowStateStore.Restore(this, _paths.WindowState);
        SourceInitialized += (_, _) => NativeMethods.UseDarkTitleBar(new WindowInteropHelper(this).Handle);
        // The WebView2 control can attach as soon as the window has a handle, before Loaded.
        SourceInitialized += (_, _) => _webReady = AttachWebViewAsync();
        Loaded += async (_, _) => await StartAsync();
        Closing += OnClosing;
    }

    private Task? _webReady;

    private async Task AttachWebViewAsync()
    {
        var env = await _webEnv;
        await Web.EnsureCoreWebView2Async(env);
    }

    private async Task StartAsync()
    {
        await (_webReady ??= AttachWebViewAsync());
        var core = Web.CoreWebView2;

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

        var services = await _services;
        _bridge = new BridgeCore(new WpfPlatform(this, core), _paths, services);
        core.WebMessageReceived += (_, e) =>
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
        };
        core.Navigate(Origin + "index.html");
    }

    private void OnClosing(object? sender, CancelEventArgs e)
    {
        WindowStateStore.Save(this, _paths.WindowState);
        _bridge?.Dispose();
    }
}
