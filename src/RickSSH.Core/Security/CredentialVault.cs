using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RickSSH.Core.Security;

/// <summary>Encrypts small secrets. The production implementation is Windows DPAPI.</summary>
public interface ISecretProtector
{
    byte[] Protect(byte[] plain);
    byte[] Unprotect(byte[] cipher);
}

/// <summary>
/// DPAPI with CurrentUser scope: only the same Windows account on the same machine can decrypt.
/// No master password to type, so saved sessions open with a double-click.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class DpapiProtector : ISecretProtector
{
    // Extra entropy binds the blobs to RickSSH: other apps running as the user cannot decrypt
    // them with a plain CryptUnprotectData call unless they also know this value.
    private static readonly byte[] Entropy = "RickSSH.vault.v1"u8.ToArray();

    public byte[] Protect(byte[] plain) => ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);

    public byte[] Unprotect(byte[] cipher) => ProtectedData.Unprotect(cipher, Entropy, DataProtectionScope.CurrentUser);
}

public static class SecretKeys
{
    public static string Password(string sessionId) => sessionId + ":password";
    public static string Passphrase(string sessionId) => sessionId + ":passphrase";
    public static string PrivateKey(string sessionId) => sessionId + ":privatekey";
}

/// <summary>
/// Passwords, key passphrases and imported private keys. Each value is encrypted on its own,
/// and the file only ever contains ciphertext.
/// </summary>
public sealed class CredentialVault
{
    private readonly string _path;
    private readonly ISecretProtector _protector;
    private readonly object _gate = new();
    private readonly Dictionary<string, string> _entries;

    public CredentialVault(string path, ISecretProtector protector)
    {
        _path = path;
        _protector = protector;
        _entries = File.Exists(path)
            ? JsonSerializer.Deserialize(File.ReadAllText(path), CoreJson.Default.DictionaryStringString) ?? new()
            : new();
    }

    public bool Has(string key)
    {
        lock (_gate)
        {
            return _entries.ContainsKey(key);
        }
    }

    public string? Get(string key)
    {
        string? b64;
        lock (_gate)
        {
            _entries.TryGetValue(key, out b64);
        }

        if (b64 is null)
        {
            return null;
        }

        var plain = _protector.Unprotect(Convert.FromBase64String(b64));
        try
        {
            return Encoding.UTF8.GetString(plain);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    /// <summary>Stores a secret; <c>null</c> or empty deletes it.</summary>
    public void Set(string key, string? value)
    {
        lock (_gate)
        {
            if (string.IsNullOrEmpty(value))
            {
                if (!_entries.Remove(key))
                {
                    return;
                }
            }
            else
            {
                var plain = Encoding.UTF8.GetBytes(value);
                try
                {
                    _entries[key] = Convert.ToBase64String(_protector.Protect(plain));
                }
                finally
                {
                    CryptographicOperations.ZeroMemory(plain);
                }
            }

            SaveLocked();
        }
    }

    public void DeleteAllFor(string sessionId)
    {
        lock (_gate)
        {
            var prefix = sessionId + ":";
            var keys = _entries.Keys.Where(k => k.StartsWith(prefix, StringComparison.Ordinal)).ToList();
            if (keys.Count == 0)
            {
                return;
            }

            foreach (var k in keys)
            {
                _entries.Remove(k);
            }

            SaveLocked();
        }
    }

    public void CopyAll(string fromSessionId, string toSessionId)
    {
        lock (_gate)
        {
            var prefix = fromSessionId + ":";
            foreach (var (k, v) in _entries.Where(e => e.Key.StartsWith(prefix, StringComparison.Ordinal)).ToList())
            {
                _entries[toSessionId + ":" + k[prefix.Length..]] = v;
            }

            SaveLocked();
        }
    }

    private void SaveLocked() => AtomicFile.WriteAllText(_path, JsonSerializer.Serialize(_entries, CoreJson.Default.DictionaryStringString));
}
