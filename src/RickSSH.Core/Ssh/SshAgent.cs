using System.Buffers.Binary;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Renci.SshNet;
using Renci.SshNet.Security;

namespace RickSSH.Core.Ssh;

/// <summary>A key the agent holds. The private half never leaves the agent (or the hardware key).</summary>
public sealed record AgentKey(string Type, byte[] Blob, string Comment)
{
    /// <summary>"SHA256:…", as ssh-add -l prints it.</summary>
    public string Fingerprint => "SHA256:" + Convert.ToBase64String(SHA256.HashData(Blob)).TrimEnd('=');

    /// <summary>A FIDO2 security key (YubiKey...): every login needs a touch.</summary>
    public bool Hardware => Type.StartsWith("sk-", StringComparison.Ordinal);

    public string PublicKeyLine => $"{Type} {Convert.ToBase64String(Blob)} {Comment}".TrimEnd();
}

/// <summary>
/// Client of the SSH agent protocol (draft-ietf-sshm-ssh-agent): lists keys and asks for signatures.
/// Windows: the OpenSSH agent's pipe (also offered by 1Password and others), then Pageant's.
/// Linux and macOS: the socket in SSH_AUTH_SOCK.
/// </summary>
public static class SshAgent
{
    private const byte Failure = 5, RequestIdentities = 11, IdentitiesAnswer = 12, SignRequest = 13, SignResponse = 14;
    private const uint RsaSha256 = 2, RsaSha512 = 4;
    private const int MaxReply = 256 * 1024; // the same limit as OpenSSH

    private static readonly TimeSpan ListTimeout = TimeSpan.FromSeconds(5);

    // Time to find the security key and touch it, or to approve the request in the agent's window.
    private static readonly TimeSpan SignTimeout = TimeSpan.FromSeconds(60);

    public static async Task<List<AgentKey>> ListAsync() => ParseIdentities(await RequestAsync([RequestIdentities], ListTimeout).ConfigureAwait(false));

    /// <summary>The signature as SSH sends it: algorithm name, signature and, for hardware keys, flags and counter.</summary>
    public static byte[] Sign(AgentKey key, byte[] data, string algorithm)
    {
        // SSH.NET asks for signatures synchronously, on the connecting thread (never the UI's).
        var reply = Task.Run(() => RequestAsync(BuildSignRequest(key.Blob, data, algorithm), SignTimeout)).GetAwaiter().GetResult();
        return ParseSignature(reply);
    }

    /// <summary>
    /// The algorithms to offer for a key. Only one, unless old algorithms are allowed: each refused
    /// offer counts as a failed login. RSA keys sign with SHA-2 (their type name means SHA-1).
    /// </summary>
    internal static string[] Algorithms(string keyType, bool legacy) => keyType switch
    {
        "ssh-rsa" => legacy ? ["rsa-sha2-512", "ssh-rsa"] : ["rsa-sha2-512"],
        "ssh-rsa-cert-v01@openssh.com" => ["rsa-sha2-512-cert-v01@openssh.com"],
        "ssh-dss" or "ssh-dss-cert-v01@openssh.com" => legacy ? [keyType] : [],
        _ => [keyType],
    };

    internal static byte[] BuildSignRequest(byte[] blob, byte[] data, string algorithm)
    {
        var flags = algorithm.StartsWith("rsa-sha2-512", StringComparison.Ordinal) ? RsaSha512
            : algorithm.StartsWith("rsa-sha2-256", StringComparison.Ordinal) ? RsaSha256 : 0;
        var m = new byte[1 + 4 + blob.Length + 4 + data.Length + 4];
        m[0] = SignRequest;
        var at = 1;
        foreach (var part in new[] { blob, data })
        {
            BinaryPrimitives.WriteUInt32BigEndian(m.AsSpan(at), (uint)part.Length);
            part.CopyTo(m, at + 4);
            at += 4 + part.Length;
        }

        BinaryPrimitives.WriteUInt32BigEndian(m.AsSpan(at), flags);
        return m;
    }

    internal static List<AgentKey> ParseIdentities(byte[] reply)
    {
        if (reply.Length < 5 || reply[0] != IdentitiesAnswer)
        {
            throw new InvalidOperationException("The SSH agent did not list its keys. Is it locked?");
        }

        var at = 1;
        var count = ReadUInt(reply, ref at);
        var keys = new List<AgentKey>();
        for (var i = 0; i < count; i++)
        {
            var blob = ReadString(reply, ref at);
            var comment = Encoding.UTF8.GetString(ReadString(reply, ref at));
            var typeAt = 0;
            keys.Add(new AgentKey(Encoding.ASCII.GetString(ReadString(blob, ref typeAt)), blob, comment));
        }

        return keys;
    }

    internal static byte[] ParseSignature(byte[] reply)
    {
        if (reply.Length < 5 || reply[0] != SignResponse)
        {
            throw new InvalidOperationException(reply is [Failure, ..]
                ? "The SSH agent refused to sign: the request was not approved, or the security key was not touched in time."
                : "The SSH agent sent an unexpected answer.");
        }

        var at = 1;
        return ReadString(reply, ref at);
    }

    private static uint ReadUInt(byte[] b, ref int at)
    {
        if (b.Length - at < 4)
        {
            throw new InvalidDataException("The SSH agent sent a broken answer.");
        }

        var v = BinaryPrimitives.ReadUInt32BigEndian(b.AsSpan(at));
        at += 4;
        return v;
    }

    private static byte[] ReadString(byte[] b, ref int at)
    {
        var n = ReadUInt(b, ref at);
        if (n > b.Length - at)
        {
            throw new InvalidDataException("The SSH agent sent a broken answer.");
        }

        var s = b.AsSpan(at, (int)n).ToArray();
        at += (int)n;
        return s;
    }

    private static async Task<byte[]> RequestAsync(byte[] message, TimeSpan timeout)
    {
        using var cts = new CancellationTokenSource(timeout);
        try
        {
            await using var s = await OpenAsync(cts.Token).ConfigureAwait(false);
            return await ExchangeAsync(s, message, cts.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            throw new TimeoutException("The SSH agent did not answer in time.");
        }
    }

    internal static async Task<byte[]> ExchangeAsync(Stream s, byte[] message, CancellationToken ct)
    {
        var packet = new byte[4 + message.Length];
        BinaryPrimitives.WriteUInt32BigEndian(packet, (uint)message.Length);
        message.CopyTo(packet, 4);
        await s.WriteAsync(packet, ct).ConfigureAwait(false);
        await s.FlushAsync(ct).ConfigureAwait(false);

        var header = new byte[4];
        await s.ReadExactlyAsync(header, ct).ConfigureAwait(false);
        var length = BinaryPrimitives.ReadUInt32BigEndian(header);
        if (length is 0 or > MaxReply)
        {
            throw new InvalidDataException("The SSH agent sent a broken answer.");
        }

        var reply = new byte[length];
        await s.ReadExactlyAsync(reply, ct).ConfigureAwait(false);
        return reply;
    }

    private static async Task<Stream> OpenAsync(CancellationToken ct)
    {
        var sock = Environment.GetEnvironmentVariable("SSH_AUTH_SOCK");
        if (OperatingSystem.IsWindows())
        {
            const string prefix = @"\\.\pipe\";
            var custom = sock is not null && sock.Replace('/', '\\').StartsWith(prefix, StringComparison.OrdinalIgnoreCase) ? sock[prefix.Length..] : null;
            foreach (var name in new[] { custom, "openssh-ssh-agent" }.OfType<string>().Distinct())
            {
                // It runs as a service of another account, so the pipe's owner can't be checked. "Identification"
                // (what ssh.exe uses) stops a fake agent from acting as you.
                if (File.Exists(prefix + name) && await TryPipeAsync(name, PipeOptions.Asynchronous, ct).ConfigureAwait(false) is { } pipe)
                {
                    return pipe;
                }
            }

            if (PageantPipe() is { } pageant && await TryPipeAsync(pageant, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly, ct).ConfigureAwait(false) is { } p)
            {
                return p;
            }

            throw new InvalidOperationException("No SSH agent is running. Start the Windows service \"OpenSSH Authentication Agent\" and add your key with ssh-add, or start Pageant (0.77 or newer) or 1Password's SSH agent.");
        }

        if (string.IsNullOrEmpty(sock))
        {
            throw new InvalidOperationException("No SSH agent is running (SSH_AUTH_SOCK is not set).");
        }

        var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        try
        {
            await socket.ConnectAsync(new UnixDomainSocketEndPoint(sock), ct).ConfigureAwait(false);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch (SocketException ex)
        {
            socket.Dispose();
            throw new InvalidOperationException("The SSH agent is not answering: " + ex.Message);
        }
    }

    private static async Task<Stream?> TryPipeAsync(string name, PipeOptions options, CancellationToken ct)
    {
        var pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, options, TokenImpersonationLevel.Identification);
        try
        {
            await pipe.ConnectAsync(2000, ct).ConfigureAwait(false);
            return pipe;
        }
        catch (Exception ex) when (ex is IOException or TimeoutException or UnauthorizedAccessException)
        {
            await pipe.DisposeAsync().ConfigureAwait(false);
            return null;
        }
    }

    /// <summary>Pageant's pipe has a name that changes: "pageant.USER.HASH".</summary>
    [SupportedOSPlatform("windows")]
    private static string? PageantPipe()
    {
        try
        {
            return Directory.EnumerateFiles(@"\\.\pipe\").Select(p => Path.GetFileName(p)!)
                .FirstOrDefault(n => n.StartsWith("pageant." + Environment.UserName + ".", StringComparison.OrdinalIgnoreCase));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}

/// <summary>Lets SSH.NET log in with a key it can't see: signing goes to the agent.</summary>
internal sealed class AgentKeySource(AgentKey key, bool legacy, Action<AgentKey> beforeSign) : IPrivateKeySource
{
    public IReadOnlyCollection<HostAlgorithm> HostKeyAlgorithms { get; } =
        SshAgent.Algorithms(key.Type, legacy).Select(a => (HostAlgorithm)new AgentAlgorithm(a, key, beforeSign)).ToArray();

    private sealed class AgentAlgorithm(string name, AgentKey key, Action<AgentKey> beforeSign) : HostAlgorithm(name)
    {
        public override byte[] Data => key.Blob;

        public override byte[] Sign(byte[] data)
        {
            beforeSign(key);
            return SshAgent.Sign(key, data, Name);
        }

        public override bool VerifySignature(byte[] data, byte[] signature) => throw new NotSupportedException();
    }
}
