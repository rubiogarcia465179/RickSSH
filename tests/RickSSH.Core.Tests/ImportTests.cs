using RickSSH.Core.Import;
using RickSSH.Core.Profiles;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Tests;

public class ImportTests
{
    [Fact]
    public void Ssh_config_hosts_become_sessions()
    {
        const string config = """
            Host *
                ServerAliveInterval 30

            Host bastion
                HostName 203.0.113.10
                User admin
                Port 2222
                IdentityFile ~/.ssh/id_bastion

            Host app1 app1.internal
                HostName 10.0.1.5
                User deploy
                ProxyJump bastion
                LocalForward 8080 localhost:80
                DynamicForward 1080
                ForwardX11 yes
            """;

        var sessions = SshConfigImporter.Parse(config, homeDir: "C:\\Users\\me");

        Assert.Equal(2, sessions.Count);
        var bastion = sessions[0];
        Assert.Equal(("bastion", "203.0.113.10", "admin", 2222), (bastion.Name, bastion.Host, bastion.Username, bastion.Port));
        Assert.Equal(AuthKind.PrivateKey, bastion.Auth);
        Assert.Equal(Path.Combine("C:\\Users\\me", ".ssh/id_bastion"), bastion.PrivateKeyPath);

        var app = sessions[1];
        Assert.Equal(bastion.Id, app.JumpSessionId);
        Assert.True(app.X11.Enabled);
        Assert.Equal(2, app.Tunnels.Count);
        Assert.Equal((TunnelKind.Local, 8080, "localhost", 80), (app.Tunnels[0].Kind, app.Tunnels[0].BindPort, app.Tunnels[0].DestHost, app.Tunnels[0].DestPort));
        Assert.Equal((TunnelKind.Dynamic, 1080), (app.Tunnels[1].Kind, app.Tunnels[1].BindPort));
    }

    [Fact]
    public void Preferred_ciphers_are_moved_to_the_front_without_losing_others()
    {
        var table = new Dictionary<string, int> { ["aes128-ctr"] = 1, ["3des-cbc"] = 2, ["aes128-gcm@openssh.com"] = 3 };
        SshConnector.PreferFirst(table, ["aes128-gcm@openssh.com", "chacha20-poly1305@openssh.com", "aes128-ctr"]);
        Assert.Equal(["aes128-gcm@openssh.com", "aes128-ctr", "3des-cbc"], table.Keys.ToArray());
    }
}

public class AlgorithmPolicyTests
{
    [Fact]
    public void Post_quantum_kex_is_proposed_first_and_legacy_is_off_by_default()
    {
        var info = new Renci.SshNet.ConnectionInfo("h", "u", new Renci.SshNet.NoneAuthenticationMethod("u"));
        SshConnector.ApplyAlgorithmPolicy(info, new AdvancedSettings());

        Assert.Equal("mlkem768x25519-sha256", info.KeyExchangeAlgorithms.Keys.First());
        Assert.Contains("sntrup761x25519-sha512", info.KeyExchangeAlgorithms.Keys);
        Assert.DoesNotContain(info.KeyExchangeAlgorithms.Keys, k => k.Contains("sha1"));
        Assert.DoesNotContain(info.Encryptions.Keys, k => k.Contains("cbc"));
        Assert.DoesNotContain(info.HmacAlgorithms.Keys, k => k.Contains("md5") || k.StartsWith("hmac-sha1"));
        Assert.DoesNotContain("ssh-rsa", info.HostKeyAlgorithms.Keys);
        Assert.Equal("ssh-ed25519", info.HostKeyAlgorithms.Keys.First());
        Assert.Equal("aes128-gcm@openssh.com", info.Encryptions.Keys.First());
    }

    [Fact]
    public void Legacy_switch_keeps_old_algorithms_for_old_devices()
    {
        var info = new Renci.SshNet.ConnectionInfo("h", "u", new Renci.SshNet.NoneAuthenticationMethod("u"));
        SshConnector.ApplyAlgorithmPolicy(info, new AdvancedSettings { AllowLegacyAlgorithms = true });
        Assert.Contains(info.KeyExchangeAlgorithms.Keys, k => k.Contains("sha1"));
        Assert.Equal("mlkem768x25519-sha256", info.KeyExchangeAlgorithms.Keys.First());
    }
}

public class MobaXtermImportTests
{
    private const string Ini = """
        [Misc]
        Something=1
        [Bookmarks]
        SubRep=
        ImgNum=42
        web-01 (10.0.0.5)=#109#0%10.0.0.5%2222%deploy%%-1%-1%uptime%%22%%0%0%0%_ProfileDir_\keys\web.pem%%-1%0%0%0%%1080%%0%0%1#MobaFont%10%0%0%-1%15#0# #-1
        no-user=#109#0%10.0.0.9%22%%%-1%-1%%%22%%0%-1%0%%%-1%0%0%0%%1080%%0%0%1
        desktop=#128#5%10.0.0.7%5900%%-1%0#MobaFont#0# #-1
        [Bookmarks_1]
        SubRep=Lab\Pis
        ImgNum=41
        pi=#109#0%192.168.1.40%22%pi%%-1%-1%%%22%%0%0%0%%%-1%0%0%0%%1080%%0%0%1#MobaFont#0# #-1
        [Passwords]
        ssh22:deploy@10.0.0.5=secret-that-must-not-be-read
        """;

    [Fact]
    public void Ssh_sessions_keep_their_details_and_folders()
    {
        var dir = Path.Combine(Path.GetTempPath(), "rickssh-moba-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(dir, "keys"));
        File.WriteAllText(Path.Combine(dir, "keys", "web.pem"), "key");
        try
        {
            var result = MobaXtermImporter.Parse(Ini.Replace("\n", "\r\n"), dir);
            Assert.Equal(1, result.Skipped); // the VNC session
            Assert.Equal(3, result.Sessions.Count);

            var web = result.Sessions[0];
            Assert.Null(web.Folder);
            Assert.Equal("web-01 (10.0.0.5)", web.Session.Name);
            Assert.Equal(("10.0.0.5", 2222, "deploy"), (web.Session.Host, web.Session.Port, web.Session.Username));
            Assert.Equal(Path.Combine(dir, "keys", "web.pem"), web.Session.PrivateKeyPath);
            Assert.Equal("uptime", web.Session.Advanced.StartupCommand);

            Assert.Equal("", result.Sessions[1].Session.Username);
            Assert.Contains("no username", result.Sessions[1].Session.Notes);

            Assert.Equal(@"Lab\Pis", result.Sessions[2].Folder);
            Assert.DoesNotContain(result.Sessions, e => (e.Session.Notes ?? "").Contains("secret"));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void A_missing_key_is_noted_instead_of_set()
    {
        var result = MobaXtermImporter.Parse(Ini, Path.Combine(Path.GetTempPath(), "does-not-exist-" + Guid.NewGuid()));
        Assert.Null(result.Sessions[0].Session.PrivateKeyPath);
        Assert.Contains("wasn't found", result.Sessions[0].Session.Notes);
    }

    [Fact]
    public void Importing_recreates_nested_folders_and_never_duplicates()
    {
        var path = Path.Combine(Path.GetTempPath(), "rickssh-store-" + Guid.NewGuid().ToString("N") + ".json");
        try
        {
            var store = ProfileStore.Load(path);
            var entries = MobaXtermImporter.Parse(Ini).Sessions.Select(e => (e.Session, e.Folder)).ToList();
            Assert.Equal(3, store.ImportTree(entries));
            Assert.Equal(0, store.ImportTree(MobaXtermImporter.Parse(Ini).Sessions.Select(e => (e.Session, e.Folder))));

            var doc = ProfileStore.Load(path).Snapshot();
            var lab = Assert.Single(doc.Folders, f => f.Name == "Lab" && f.ParentId is null);
            var pis = Assert.Single(doc.Folders, f => f.Name == "Pis" && f.ParentId == lab.Id);
            Assert.Equal(pis.Id, doc.Sessions.Single(s => s.Name == "pi").FolderId);
            Assert.Null(doc.Sessions.Single(s => s.Name == "no-user").FolderId);
            Assert.Equal(3, doc.Sessions.Count);
        }
        finally
        {
            File.Delete(path);
        }
    }
}
