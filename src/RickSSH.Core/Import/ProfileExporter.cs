using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;

namespace RickSSH.Core.Import;

public sealed class ExportBundle
{
    public string Format { get; set; } = "rickssh-export";
    public int Version { get; set; } = 1;
    public string Kdf { get; set; } = "PBKDF2-SHA256";
    public int Iterations { get; set; }
    public string Salt { get; set; } = "";
    public string Nonce { get; set; } = "";
    public string Tag { get; set; } = "";
    public string Ciphertext { get; set; } = "";
}

public sealed class ExportPayload
{
    public ProfileDocument Profiles { get; set; } = new();
    public Dictionary<string, string> Secrets { get; set; } = new();
}

/// <summary>
/// Moves sessions (and optionally their secrets) to another PC. DPAPI blobs only open on the
/// machine that made them, so the export re-encrypts with a passphrase: PBKDF2 + AES-256-GCM.
/// </summary>
public static class ProfileExporter
{
    internal const int Iterations = 600_000;

    /// <summary>The vault entries a session can have.</summary>
    internal static IEnumerable<string> SecretKeysOf(SessionProfile s) =>
        new[] { SecretKeys.Password(s.Id), SecretKeys.Passphrase(s.Id), SecretKeys.PrivateKey(s.Id) }
            .Concat(s.Bridges.Select(b => SecretKeys.Password(BridgeHop.SecretId(s.Id, b.Id))));

    public static string Export(ProfileStore store, CredentialVault vault, string passphrase, bool includeSecrets)
    {
        var payload = new ExportPayload { Profiles = store.Snapshot() };
        if (includeSecrets)
        {
            foreach (var s in payload.Profiles.Sessions)
            {
                foreach (var secretKey in SecretKeysOf(s))
                {
                    if (vault.Get(secretKey) is { } v)
                    {
                        payload.Secrets[secretKey] = v;
                    }
                }
            }
        }
        else
        {
            foreach (var s in payload.Profiles.Sessions)
            {
                s.HasSavedPassword = s.HasSavedPassphrase = s.HasVaultKey = false;
            }
        }

        var plain = JsonSerializer.SerializeToUtf8Bytes(payload, CoreJson.Default.ExportPayload);
        var salt = RandomNumberGenerator.GetBytes(16);
        var key = DeriveKey(passphrase, salt, Iterations);
        try
        {
            return Seal(plain, key, salt, "rickssh-export");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
            CryptographicOperations.ZeroMemory(key);
        }
    }

    internal static byte[] DeriveKey(string passphrase, byte[] salt, int iterations = Iterations) =>
        // The count comes from the file: a damaged one must not hang the app.
        iterations is < 100_000 or > 10_000_000
            ? throw new InvalidDataException("Not a RickSSH file.")
            : Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(passphrase), salt, iterations, HashAlgorithmName.SHA256, 32);

    /// <summary>AES-256-GCM with a new nonce, as text.</summary>
    internal static string Seal(byte[] plain, byte[] key, byte[] salt, string format)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var cipher = new byte[plain.Length];
        var tag = new byte[16];
        using (var gcm = new AesGcm(key, 16))
        {
            gcm.Encrypt(nonce, plain, cipher, tag);
        }

        return JsonSerializer.Serialize(new ExportBundle
        {
            Format = format,
            Iterations = Iterations,
            Salt = Convert.ToBase64String(salt),
            Nonce = Convert.ToBase64String(nonce),
            Tag = Convert.ToBase64String(tag),
            Ciphertext = Convert.ToBase64String(cipher),
        }, CoreJson.Default.ExportBundle);
    }

    /// <summary>Decrypts a bundle. Throws <see cref="CryptographicException"/> on a wrong passphrase.</summary>
    public static ExportPayload Decrypt(string bundleJson, string passphrase)
    {
        var b = Parse(bundleJson, "rickssh-export");
        var key = DeriveKey(passphrase, Convert.FromBase64String(b.Salt), b.Iterations);
        var plain = Open(b, key);
        CryptographicOperations.ZeroMemory(key);
        return JsonSerializer.Deserialize(plain, CoreJson.Default.ExportPayload)!;
    }

    internal static ExportBundle Parse(string json, string format)
    {
        var b = JsonSerializer.Deserialize(json, CoreJson.Default.ExportBundle);
        return b?.Format == format ? b : throw new InvalidDataException("Not a RickSSH " + format["rickssh-".Length..] + ".");
    }

    internal static byte[] Open(ExportBundle b, byte[] key)
    {
        var cipher = Convert.FromBase64String(b.Ciphertext);
        var plain = new byte[cipher.Length];
        using (var gcm = new AesGcm(key, 16))
        {
            gcm.Decrypt(Convert.FromBase64String(b.Nonce), cipher, Convert.FromBase64String(b.Tag), plain);
        }

        return plain;
    }

    /// <summary>Adds the bundle's sessions under fresh ids (never overwrites existing ones).</summary>
    public static int Import(ExportPayload payload, ProfileStore store, CredentialVault vault)
    {
        var folderMap = new Dictionary<string, string>();
        var doc = payload.Profiles;
        // Tabs are matched by name, so "Work" lands in this PC's "Work" tab.
        var existing = store.Snapshot().Spaces;
        var spaceMap = new Dictionary<string, string>();
        foreach (var sp in doc.Spaces)
        {
            spaceMap[sp.Id] = existing.FirstOrDefault(e => e.Name.Equals(sp.Name, StringComparison.OrdinalIgnoreCase))?.Id
                              ?? store.AddSpace(sp.Name).Id;
        }

        string? MapSpace(string? id) => id is not null && spaceMap.TryGetValue(id, out var m) ? m : null;
        // Parents first, so every folder's parent already exists when it is added.
        var pending = new List<SessionFolder>(doc.Folders);
        while (pending.Count > 0)
        {
            var ready = pending.Where(f => f.ParentId is null || folderMap.ContainsKey(f.ParentId)).ToList();
            if (ready.Count == 0)
            {
                break;
            }

            foreach (var f in ready)
            {
                folderMap[f.Id] = store.AddFolder(f.Name, f.ParentId is null ? null : folderMap[f.ParentId], MapSpace(f.SpaceId)).Id;
                pending.Remove(f);
            }
        }

        var idMap = doc.Sessions.ToDictionary(s => s.Id, _ => Ids.New());
        foreach (var s in doc.Sessions)
        {
            var oldId = s.Id;
            s.Id = idMap[oldId];
            s.FolderId = s.FolderId is not null && folderMap.TryGetValue(s.FolderId, out var nf) ? nf : null;
            s.JumpSessionId = s.JumpSessionId is not null && idMap.TryGetValue(s.JumpSessionId, out var nj) ? nj : null;
            s.Bridges.RemoveAll(b => b.SessionId is not null && !idMap.ContainsKey(b.SessionId));
            foreach (var b in s.Bridges)
            {
                b.SessionId = b.SessionId is null ? null : idMap[b.SessionId];
                if (payload.Secrets.TryGetValue(SecretKeys.Password(BridgeHop.SecretId(oldId, b.Id)), out var hv))
                {
                    vault.Set(SecretKeys.Password(BridgeHop.SecretId(s.Id, b.Id)), hv);
                }

                b.HasSavedPassword = vault.Has(SecretKeys.Password(BridgeHop.SecretId(s.Id, b.Id)));
            }

            s.SpaceId = MapSpace(s.SpaceId);
            foreach (var suffix in new[] { "password", "passphrase", "privatekey" })
            {
                if (payload.Secrets.TryGetValue($"{oldId}:{suffix}", out var v))
                {
                    vault.Set($"{s.Id}:{suffix}", v);
                }
            }

            s.HasSavedPassword = vault.Has(SecretKeys.Password(s.Id));
            s.HasSavedPassphrase = vault.Has(SecretKeys.Passphrase(s.Id));
            s.HasVaultKey = vault.Has(SecretKeys.PrivateKey(s.Id));
        }

        return store.AddMany(doc.Sessions, null);
    }
}
