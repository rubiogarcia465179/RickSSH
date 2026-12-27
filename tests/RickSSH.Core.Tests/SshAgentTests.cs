using System.Buffers.Binary;
using System.Text;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Tests;

public class SshAgentTests
{
    private static byte[] Str(byte[] b)
    {
        var r = new byte[4 + b.Length];
        BinaryPrimitives.WriteUInt32BigEndian(r, (uint)b.Length);
        b.CopyTo(r, 4);
        return r;
    }

    private static byte[] Str(string s) => Str(Encoding.UTF8.GetBytes(s));

    private static byte[] Blob(string type) => [.. Str(type), .. Str("key material")];

    [Fact]
    public void Lists_the_agents_keys()
    {
        byte[] reply = [12, 0, 0, 0, 2, .. Str(Blob("ssh-ed25519")), .. Str("laptop"), .. Str(Blob("sk-ssh-ed25519@openssh.com")), .. Str("yubikey")];
        var keys = SshAgent.ParseIdentities(reply);
        Assert.Equal(["laptop", "yubikey"], keys.Select(k => k.Comment));
        Assert.False(keys[0].Hardware);
        Assert.True(keys[1].Hardware);
        Assert.StartsWith("SHA256:", keys[0].Fingerprint);
        Assert.StartsWith("ssh-ed25519 AAAA", keys[0].PublicKeyLine);
    }

    [Fact]
    public void Broken_answers_are_errors_not_crashes()
    {
        Assert.Throws<InvalidOperationException>(() => SshAgent.ParseIdentities([5]));
        Assert.Throws<InvalidDataException>(() => SshAgent.ParseIdentities([12, 0, 0, 0, 1, 255, 255, 255, 255]));
        Assert.Throws<InvalidDataException>(() => SshAgent.ParseIdentities([12, 255, 255, 255, 255]));
        Assert.Contains("refused", Assert.Throws<InvalidOperationException>(() => SshAgent.ParseSignature([5])).Message);
    }

    [Fact]
    public void Rsa_keys_sign_with_sha2_and_offer_one_algorithm()
    {
        Assert.Equal(["rsa-sha2-512"], SshAgent.Algorithms("ssh-rsa", legacy: false));
        Assert.Equal(["ssh-ed25519"], SshAgent.Algorithms("ssh-ed25519", legacy: false));
        Assert.Empty(SshAgent.Algorithms("ssh-dss", legacy: false));

        var m = SshAgent.BuildSignRequest([1, 2], [3], "rsa-sha2-512");
        Assert.Equal<byte>([13, 0, 0, 0, 2, 1, 2, 0, 0, 0, 1, 3, 0, 0, 0, 4], m);
        Assert.Equal(0, SshAgent.BuildSignRequest([1], [2], "ssh-ed25519")[^1]);
    }
}
