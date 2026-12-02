using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Renci.SshNet;

namespace RickSSH.Core.Security;

public sealed record GeneratedKey(string PrivateKeyPem, string PublicKeyLine, string Fingerprint);

/// <summary>Key generation and public-key extraction, built on .NET crypto and SSH.NET's key parser.</summary>
public static class KeyTools
{
    /// <summary>
    /// Generates an ECDSA P-256 key pair with .NET's built-in crypto (hardware accelerated, no extra
    /// dependency). Every OpenSSH server since 5.7 accepts ecdsa-sha2-nistp256.
    /// </summary>
    public static GeneratedKey GenerateEcdsaP256(string comment)
    {
        using var ec = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var q = ec.ExportParameters(includePrivateParameters: false).Q;
        var point = new byte[1 + q.X!.Length + q.Y!.Length];
        point[0] = 0x04; // uncompressed point
        q.X.CopyTo(point, 1);
        q.Y.CopyTo(point, 1 + q.X.Length);

        var blob = Concat(SshString("ecdsa-sha2-nistp256"), SshString("nistp256"), SshBytes(point));
        return new GeneratedKey(
            ec.ExportECPrivateKeyPem(),
            $"ecdsa-sha2-nistp256 {Convert.ToBase64String(blob)} {comment}".TrimEnd(),
            Fingerprint(blob));
    }

    /// <summary>OpenSSH public key line for any private key SSH.NET can read (RSA, ECDSA, Ed25519).</summary>
    public static string PublicKeyLine(string privateKeyText, string? passphrase, string comment)
    {
        using var ms = new MemoryStream(Encoding.UTF8.GetBytes(privateKeyText));
        using var key = string.IsNullOrEmpty(passphrase) ? new PrivateKeyFile(ms) : new PrivateKeyFile(ms, passphrase);
        var blob = key.HostKeyAlgorithms.First().Data;
        // The blob starts with the key type ("ssh-rsa", "ssh-ed25519", ...); RSA's first host
        // algorithm is "rsa-sha2-512", which is a signature name, not a key type.
        var type = ReadSshString(blob);
        return $"{type} {Convert.ToBase64String(blob)} {comment}".TrimEnd();
    }

    public static string Fingerprint(byte[] publicKeyBlob) =>
        "SHA256:" + Convert.ToBase64String(SHA256.HashData(publicKeyBlob)).TrimEnd('=');

    public static string FingerprintOfLine(string publicKeyLine)
    {
        var parts = publicKeyLine.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return parts.Length >= 2 ? Fingerprint(Convert.FromBase64String(parts[1])) : "";
    }

    internal static string ReadSshString(ReadOnlySpan<byte> data)
    {
        var len = (int)BinaryPrimitives.ReadUInt32BigEndian(data);
        return Encoding.ASCII.GetString(data.Slice(4, len));
    }

    private static byte[] SshString(string s) => SshBytes(Encoding.ASCII.GetBytes(s));

    private static byte[] SshBytes(byte[] b)
    {
        var r = new byte[4 + b.Length];
        BinaryPrimitives.WriteUInt32BigEndian(r, (uint)b.Length);
        b.CopyTo(r, 4);
        return r;
    }

    private static byte[] Concat(params byte[][] parts)
    {
        var r = new byte[parts.Sum(p => p.Length)];
        var o = 0;
        foreach (var p in parts)
        {
            p.CopyTo(r, o);
            o += p.Length;
        }

        return r;
    }
}
