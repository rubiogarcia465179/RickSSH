using RickSSH.Core.Security;

namespace RickSSH.Core.Ssh;

public sealed record SecretAnswer(string Value, bool Save);

/// <summary>Questions the SSH layer may need to ask the user. The app answers them in its UI.</summary>
public interface IConnectPrompts
{
    /// <summary>Asked for unknown or changed host keys. Return true to trust (and remember) the key.</summary>
    Task<bool> ConfirmHostKeyAsync(HostKeyInfo key, HostKeyStatus status, string? previousSha256);

    /// <summary>Asked when a password, passphrase or one-time code is needed and none is saved.</summary>
    Task<SecretAnswer?> AskSecretAsync(string sessionName, string prompt, bool offerSave);

    /// <summary>Something to do outside the app before the login goes on, such as touching a security key.</summary>
    void Tell(string text) { }
}
