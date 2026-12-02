using System.Windows;
using System.Windows.Threading;

namespace RickSSH.App;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        DispatcherUnhandledException += OnUnhandled;
        base.OnStartup(e);
    }

    private static void OnUnhandled(object sender, DispatcherUnhandledExceptionEventArgs e)
    {
        // Keep the app (and every other open session) alive; show what went wrong.
        MessageBox.Show(e.Exception.Message, "RickSSH", MessageBoxButton.OK, MessageBoxImage.Warning);
        e.Handled = true;
    }
}
