using System.Runtime.InteropServices;
using RickSSH.Core.Import;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;

namespace RickSSH.Core.Tests;

public class SecurityTests
{
    [Fact]
    public void Vault_round_trips_and_never_stores_plaintext()
    {
        using var dir = new TempDir();
        var vault = new CredentialVault(dir.File("v.bin"), new XorProtector());
        vault.Set(SecretKeys.Password("s1"), "hunter2-secret");

        Assert.DoesNotContain("hunter2", File.ReadAllText(dir.File("v.bin")));
        var reopened = new CredentialVault(dir.File("v.bin"), new XorProtector());
        Assert.Equal("hunter2-secret", reopened.Get(SecretKeys.Password("s1")));

        reopened.Set(SecretKeys.Password("s1"), null);
        Assert.False(reopened.Has(SecretKeys.Password("s1")));
    }

    [Fact]
    public void Vault_copies_and_deletes_per_session()
    {
        using var dir = new TempDir();
        var vault = new CredentialVault(dir.File("v.bin"), new XorProtector());
        vault.Set(SecretKeys.Password("a"), "p");
        vault.Set(SecretKeys.PrivateKey("a"), "k");
        vault.Set(SecretKeys.Password("ab"), "other"); // prefix lookalike must survive

        vault.CopyAll("a", "b");
        vault.DeleteAllFor("a");

        Assert.Equal("p", vault.Get(SecretKeys.Password("b")));
        Assert.Equal("k", vault.Get(SecretKeys.PrivateKey("b")));
        Assert.Null(vault.Get(SecretKeys.Password("a")));
        Assert.Equal("other", vault.Get(SecretKeys.Password("ab")));
    }

    [Fact]
    public void Dpapi_protector_round_trips_on_windows()
    {
        if (!RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
        {
            return;
        }

        var p = new DpapiProtector();
        var cipher = p.Protect("secret"u8.ToArray());
        Assert.NotEqual("secret"u8.ToArray(), cipher);
        Assert.Equal("secret"u8.ToArray(), p.Unprotect(cipher));
    }

    [Fact]
    public void Known_hosts_trust_on_first_use_and_detect_changes()
    {
        using var dir = new TempDir();
        var store = new KnownHostsStore(dir.File("k.json"));
        var key = new HostKeyInfo("Server.LAN", 22, "ssh-ed25519", "SHA256:aaa", 256);

        Assert.Equal(HostKeyStatus.Unknown, store.Check(key, out _));
        store.Trust(key);

        var reloaded = new KnownHostsStore(dir.File("k.json"));
        Assert.Equal(HostKeyStatus.Trusted, reloaded.Check(key with { Host = "server.lan" }, out _));
        Assert.Equal(HostKeyStatus.Changed, reloaded.Check(key with { Sha256 = "SHA256:bbb" }, out var prev));
        Assert.Equal("SHA256:aaa", prev);
        Assert.Equal(HostKeyStatus.Unknown, reloaded.Check(key with { Port = 2222 }, out _));
    }

    [Fact]
    public void Generated_key_is_readable_by_sshnet_and_public_key_matches()
    {
        var key = KeyTools.GenerateEcdsaP256("me@pc");

        Assert.StartsWith("ecdsa-sha2-nistp256 ", key.PublicKeyLine);
        Assert.EndsWith(" me@pc", key.PublicKeyLine);
        var derived = KeyTools.PublicKeyLine(key.PrivateKeyPem, null, "me@pc");
        Assert.Equal(key.PublicKeyLine, derived);
        Assert.Equal(key.Fingerprint, KeyTools.FingerprintOfLine(derived));
        Assert.StartsWith("SHA256:", key.Fingerprint);
    }

    [Fact]
    public void Export_round_trips_with_secrets_and_rejects_wrong_passphrase()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        var vault = new CredentialVault(dir.File("v.bin"), new XorProtector());
        var folder = store.AddFolder("Prod", null);
        var gw = store.Upsert(new SessionProfile { Name = "gw", Host = "gw", FolderId = folder.Id });
        var app = store.Upsert(new SessionProfile { Name = "app", Host = "app", JumpSessionId = gw.Id, FolderId = folder.Id });
        vault.Set(SecretKeys.Password(app.Id), "pw");

        var bundle = ProfileExporter.Export(store, vault, "correct horse", includeSecrets: true);
        Assert.DoesNotContain("\"pw\"", bundle);
        Assert.ThrowsAny<System.Security.Cryptography.CryptographicException>(() => ProfileExporter.Decrypt(bundle, "wrong"));

        using var dir2 = new TempDir();
        var store2 = ProfileStore.Load(dir2.File("s.json"));
        var vault2 = new CredentialVault(dir2.File("v.bin"), new XorProtector());
        Assert.Equal(2, ProfileExporter.Import(ProfileExporter.Decrypt(bundle, "correct horse"), store2, vault2));

        var doc = store2.Snapshot();
        var app2 = doc.Sessions.Single(s => s.Name == "app");
        var gw2 = doc.Sessions.Single(s => s.Name == "gw");
        Assert.NotEqual(app.Id, app2.Id);
        Assert.Equal(gw2.Id, app2.JumpSessionId);
        Assert.Equal(doc.Folders.Single().Id, app2.FolderId);
        Assert.Equal("pw", vault2.Get(SecretKeys.Password(app2.Id)));
        Assert.True(app2.HasSavedPassword);
    }
}

public class AesGcmProtectorTests
{
    [Fact]
    public void Round_trips_and_detects_tampering()
    {
        var key = System.Security.Cryptography.RandomNumberGenerator.GetBytes(32);
        var p = new AesGcmProtector(key);
        var blob = p.Protect("s3cret"u8.ToArray());
        Assert.Equal("s3cret"u8.ToArray(), p.Unprotect(blob));

        blob[^1] ^= 1;
        Assert.ThrowsAny<System.Security.Cryptography.CryptographicException>(() => p.Unprotect(blob));
        Assert.ThrowsAny<System.Security.Cryptography.CryptographicException>(() =>
            new AesGcmProtector(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32)).Unprotect(p.Protect([1, 2, 3])));
    }
}
