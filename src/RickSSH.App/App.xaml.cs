using System.Windows;
using System.Windows.Threading;

namespace RickSSH.App;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += OnUnhandled;
        // WPF draws nothing but the window frame here (Edge's WebView2 renders the whole UI on its own
        // GPU process), so it needs no Direct3D device of its own: on some GPU drivers that device
        // alone kept ~250 MB of memory in RickSSH.exe.
        System.Windows.Media.RenderOptions.ProcessRenderMode = System.Windows.Interop.RenderMode.SoftwareOnly;
        base.OnStartup(e);
    }

    private static void OnUnhandled(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        // Keep the app (and every other open session) alive; show what went wrong.
        MessageBox.Show(e.Exception.Message, "RickSSH", MessageBoxButton.OK, MessageBoxImage.Warning);
        e.Handled = true;
    }
}
