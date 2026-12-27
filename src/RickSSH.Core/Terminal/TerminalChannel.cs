using Renci.SshNet;

namespace RickSSH.Core.Terminal;

/// <summary>What a terminal reads from and writes to: a shell on a server, or one on this computer.</summary>
public interface ITerminalChannel : IDisposable
{
    /// <summary>Blocks until there is output; 0 = the shell ended.</summary>
    int Read(byte[] buffer, int offset, int count);

    bool DataAvailable { get; }

    void Write(byte[] buffer, int offset, int count);

    void Flush();

    void Resize(int cols, int rows);
}

internal sealed class SshTerminalChannel(ShellStream stream) : ITerminalChannel
{
    public int Read(byte[] buffer, int offset, int count) => stream.Read(buffer, offset, count);

    public bool DataAvailable => stream.DataAvailable;

    public void Write(byte[] buffer, int offset, int count) => stream.Write(buffer, offset, count);

    public void Flush() => stream.Flush();

    public void Resize(int cols, int rows) => stream.ChangeWindowSize((uint)cols, (uint)rows, 0, 0);

    public void Dispose() => stream.Dispose();
}
