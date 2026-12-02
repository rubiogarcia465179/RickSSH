using RickSSH.Core.Security;

namespace RickSSH.Core.Tests;

/// <summary>Reversible stand-in for DPAPI so vault tests run on any OS.</summary>
internal sealed class XorProtector : ISecretProtector
{
    public byte[] Protect(byte[] plain) => plain.Select(b => (byte)(b ^ 0x5A)).Prepend((byte)1).ToArray();

    public byte[] Unprotect(byte[] cipher) => cipher.Skip(1).Select(b => (byte)(b ^ 0x5A)).ToArray();
}

internal sealed class TempDir : IDisposable
{
    public TempDir() => Directory.CreateDirectory(Path);

    public string Path { get; } = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "rickssh-tests-" + Guid.NewGuid().ToString("N"));

    public string File(string name) => System.IO.Path.Combine(Path, name);

    public void Dispose()
    {
        try
        {
            Directory.Delete(Path, recursive: true);
        }
        catch (IOException)
        {
        }
    }
}
