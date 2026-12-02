using System.Security.Cryptography;

namespace RickSSH.Core.Security;

/// <summary>
/// AES-256-GCM with a per-user master key. Used on Linux and macOS, where the master key itself
/// lives in the OS keyring (Secret Service / Keychain), just as DPAPI keys live in Windows.
/// Blob layout: version(1) | nonce(12) | tag(16) | ciphertext.
/// </summary>
public sealed class AesGcmProtector : ISecretProtector
{
    private readonly byte[] _key;

    public AesGcmProtector(byte[] key)
    {
        if (key.Length != 32)
        {
            throw new ArgumentException("Master key must be 32 bytes.", nameof(key));
        }

        _key = key;
    }

    public byte[] Protect(byte[] plain)
    {
        var blob = new byte[1 + 12 + 16 + plain.Length];
        blob[0] = 1;
        var nonce = blob.AsSpan(1, 12);
        RandomNumberGenerator.Fill(nonce);
        using var gcm = new AesGcm(_key, 16);
        gcm.Encrypt(nonce, plain, blob.AsSpan(29), blob.AsSpan(13, 16));
        return blob;
    }

    public byte[] Unprotect(byte[] blob)
    {
        if (blob.Length < 29 || blob[0] != 1)
        {
            throw new CryptographicException("Unknown vault entry format.");
        }

        var plain = new byte[blob.Length - 29];
        using var gcm = new AesGcm(_key, 16);
        gcm.Decrypt(blob.AsSpan(1, 12), blob.AsSpan(29), blob.AsSpan(13, 16), plain);
        return plain;
    }
}
