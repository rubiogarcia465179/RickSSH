using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using RickSSH.Core;
using RickSSH.Core.Security;

namespace RickSSH.Desktop;

/// <summary>
/// Where the vault's 256-bit master key lives on each OS:
/// Windows = DPAPI (no master key needed), macOS = login Keychain, Linux = Secret Service
/// (GNOME Keyring / KWallet via secret-tool). If no keyring is available on Linux, the key is
/// kept in a file only your user can read, and that is said clearly in the docs.
/// </summary>
internal static class MasterKeyStore
{
    private const string Service = "RickSSH";
    private const string Account = "vault-master-key";

    public static ISecretProtector CreateProtector(AppPaths paths)
    {
        if (RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
        {
#pragma warning disable CA1416
            return new DpapiProtector();
#pragma warning restore CA1416
        }

        return new AesGcmProtector(LoadOrCreate(paths));
    }

    private static byte[] LoadOrCreate(AppPaths paths)
    {
        var mac = RuntimeInformation.IsOSPlatform(OSPlatform.OSX);
        var existing = mac
            ? Run("security", ["find-generic-password", "-s", Service, "-a", Account, "-w"])
            : Run("secret-tool", ["lookup", "service", Service, "account", Account]);
        if (TryDecode(existing) is { } key)
        {
            return key;
        }

        var file = Path.Combine(paths.SecretDir, "vault.key");
        if (File.Exists(file) && TryDecode(File.ReadAllText(file)) is { } fileKey)
        {
            return fileKey;
        }

        var fresh = RandomNumberGenerator.GetBytes(32);
        var b64 = Convert.ToBase64String(fresh);
        var stored = mac
            ? Run("security", ["add-generic-password", "-U", "-s", Service, "-a", Account, "-l", "RickSSH vault key", "-w", b64]) is not null
            : Run("secret-tool", ["store", "--label=RickSSH vault key", "service", Service, "account", Account], b64) is not null;
        if (!stored)
        {
            // No keyring (e.g. a minimal Linux without a desktop keyring): user-only file.
            File.WriteAllText(file, b64);
            if (!OperatingSystem.IsWindows())
            {
                File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            }
        }

        return fresh;
    }

    private static byte[]? TryDecode(string? b64)
    {
        try
        {
            var k = string.IsNullOrWhiteSpace(b64) ? null : Convert.FromBase64String(b64.Trim());
            return k is { Length: 32 } ? k : null;
        }
        catch (FormatException)
        {
            return null;
        }
    }

    private static string? Run(string file, string[] args, string? stdin = null)
    {
        try
        {
            var psi = new ProcessStartInfo(file) { RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = stdin is not null, UseShellExecute = false };
            foreach (var a in args)
            {
                psi.ArgumentList.Add(a);
            }

            using var p = Process.Start(psi)!;
            if (stdin is not null)
            {
                p.StandardInput.Write(stdin);
                p.StandardInput.Close();
            }

            var output = p.StandardOutput.ReadToEnd();
            p.WaitForExit(10_000);
            return p.ExitCode == 0 ? output : null;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return null;
        }
    }
}
