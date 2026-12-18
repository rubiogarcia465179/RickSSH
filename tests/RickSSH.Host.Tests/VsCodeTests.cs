using System.Text;
using RickSSH.Core.Profiles;
using RickSSH.Host;

namespace RickSSH.Host.Tests;

public class VsCodeTests
{
    [Fact]
    public void Standard_port_uses_user_at_host()
    {
        var uri = VsCodeLauncher.FolderUri(new SessionProfile { Host = "10.0.0.5", Username = "deploy" }, "/var/www/my site");
        Assert.Equal("vscode-remote://ssh-remote+deploy@10.0.0.5/var/www/my%20site", uri);
    }

    [Fact]
    public void Custom_port_uses_hex_json_authority()
    {
        var uri = VsCodeLauncher.FolderUri(new SessionProfile { Host = "srv", Username = "me", Port = 2222 }, "/home/me");
        var hex = uri["vscode-remote://ssh-remote+".Length..uri.IndexOf('/', "vscode-remote://".Length)];
        var json = Encoding.UTF8.GetString(Convert.FromHexString(hex));
        Assert.Equal("""{"hostName":"srv","user":"me","port":2222}""", json);
        Assert.EndsWith("/home/me", uri);
    }

    [Fact]
    public void Bridged_sessions_are_refused_with_an_explanation()
    {
        var ex = Assert.Throws<InvalidOperationException>(() => VsCodeLauncher.Open(new SessionProfile { Host = "h", JumpSessionId = "gw" }, "/", "windows"));
        Assert.Contains("SSH bridge", ex.Message);
    }
}

public class InstallKeyTests
{
    private const string Key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample me@pc";

    [Fact]
    public void Posix_command_is_idempotent_and_private()
    {
        var cmd = BridgeCore.PosixInstallKeyCommand(Key);
        Assert.StartsWith("umask 077;", cmd);
        Assert.Contains("grep -qxF '" + Key + "'", cmd);
    }

    [Fact]
    public void Windows_command_is_encoded_powershell_covering_admins()
    {
        var cmd = BridgeCore.WindowsInstallKeyCommand(Key);
        Assert.StartsWith("powershell -NoProfile -NonInteractive -EncodedCommand ", cmd);
        var script = System.Text.Encoding.Unicode.GetString(Convert.FromBase64String(cmd.Split(' ').Last()));
        Assert.Contains("$k='" + Key + "'", script);
        Assert.Contains("administrators_authorized_keys", script);
        Assert.Contains("authorized_keys", script);
    }
}
