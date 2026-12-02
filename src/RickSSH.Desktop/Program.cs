using System.Drawing;
using Photino.NET;
using RickSSH.Core;
using RickSSH.Host;

namespace RickSSH.Desktop;

internal static class Program
{
    private const string Origin = "app://localhost/";

    [STAThread]
    private static void Main()
    {
        var paths = AppPaths.Default();
        var services = AppServices.Load(paths, MasterKeyStore.CreateProtector(paths));
        var www = Path.Combine(AppContext.BaseDirectory, "wwwroot");

        var window = new PhotinoWindow()
            .SetTitle("RickSSH")
            .SetUseOsDefaultSize(false)
            .SetSize(new Size(1400, 860))
            .SetMinSize(720, 420)
            .Center()
            .SetIconFile(Path.Combine(AppContext.BaseDirectory, "rickssh.png"))
            .SetContextMenuEnabled(false)
            .SetDevToolsEnabled(Environment.GetEnvironmentVariable("RICKSSH_DEVTOOLS") == "1")
            .SetSmoothScrollingEnabled(false)
            .SetJavascriptClipboardAccessEnabled(true)
            // The UI is served from memory-mapped local files under a private scheme, never the network.
            .RegisterCustomSchemeHandler("app", (object sender, string scheme, string url, out string contentType) => Serve(www, url, out contentType));

        var platform = new PhotinoPlatform(window);
        BridgeCore? bridge = null;
        window.RegisterWebMessageReceivedHandler((_, message) => bridge?.OnMessage(message));
        window.RegisterWindowCreatedHandler((_, _) => platform.CaptureUiThread());
        bridge = new BridgeCore(platform, paths, services);

        window.Load(new Uri(Origin + "index.html"));
        window.WaitForClose();
        bridge.Dispose();
    }

    private static Stream Serve(string root, string url, out string contentType)
    {
        var rel = Uri.UnescapeDataString(new Uri(url).AbsolutePath.TrimStart('/'));
        if (rel.Length == 0)
        {
            rel = "index.html";
        }

        var full = Path.GetFullPath(Path.Combine(root, rel));
        if (!full.StartsWith(Path.GetFullPath(root), StringComparison.Ordinal) || !File.Exists(full))
        {
            contentType = "text/plain";
            return new MemoryStream("not found"u8.ToArray());
        }

        contentType = Path.GetExtension(full).ToLowerInvariant() switch
        {
            ".html" => "text/html",
            ".js" => "text/javascript",
            ".css" => "text/css",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".woff2" => "font/woff2",
            _ => "application/octet-stream",
        };
        return File.OpenRead(full);
    }
}
