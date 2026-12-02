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
