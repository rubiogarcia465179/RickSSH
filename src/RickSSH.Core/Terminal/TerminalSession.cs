using System.Text;
using System.Threading.Channels;
using Renci.SshNet;
using RickSSH.Core.Ssh;

namespace RickSSH.Core.Terminal;

/// <summary>Where terminal output goes. Called from the session's reader thread.</summary>
public interface ITerminalSink
{
    void Output(string terminalId, string text);
    void CwdChanged(string terminalId, string cwd);
    void Closed(string terminalId, string reason);
}

/// <summary>
/// One interactive shell channel. The hot paths are deliberately simple:
/// <list type="bullet">
/// <item>Output: a dedicated reader thread blocks on the channel, drains everything already
/// buffered into one batch (so bursts cross to the UI as one message while a lone keystroke echo
/// goes out immediately), decodes UTF-8 statefully and hands text to the sink.</item>
/// <item>Input: keystrokes are queued without blocking the UI thread; a writer drains the queue
/// and flushes once per burst.</item>
/// <item>Flow control: the UI acknowledges what xterm.js has rendered. Above a high watermark
/// the reader stops pulling, so a runaway <c>cat</c> cannot freeze the UI, and Ctrl+C still
/// goes through because input is independent.</item>
/// </list>
/// </summary>
public sealed class TerminalSession : IDisposable
{
    // UTF-16 chars in flight to xterm.js. Big enough to keep xterm.js parsing at full speed
    // (measured: 192K halves single-terminal throughput); typing latency in one pane while
    // others flood is handled in the UI by input priority, not by starving the floods here.
    public const int HighWater = 1 << 20;
    public const int LowWater = 256 << 10;

    private static readonly TimeSpan PromptQuiet = TimeSpan.FromMilliseconds(250);
    private static readonly TimeSpan PromptWaitMax = TimeSpan.FromSeconds(4);
    private static readonly TimeSpan MarkerTimeout = TimeSpan.FromSeconds(2.5);

    // A slow link (Wi-Fi coming back after sleep) can take longer than MarkerTimeout to echo the
    // injected line; waiting up to this long keeps that echo off the screen.
    private static readonly TimeSpan MarkerTimeoutMax = TimeSpan.FromSeconds(12);
    private DateTime _injectedAt;

    private readonly ShellStream _stream;
    private readonly ITerminalSink _sink;
    private readonly Channel<byte[]> _input = Channel.CreateUnbounded<byte[]>(new UnboundedChannelOptions { SingleReader = true });
    private readonly ManualResetEventSlim _resume = new(true);
    private readonly Osc7Tracker _osc7 = new();
    private readonly ShellIntegrationFilter _filter = new();
    private readonly TaskCompletionSource _inputOpen = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly object _deliverLock = new();
    private readonly object _writeLock = new();
    private readonly string? _injection;
    private readonly string? _startupCommand;
    private readonly Timer? _quietTimer;
    private readonly Timer? _deadlineTimer;
    private Timer? _markerTimer;
    private long _unacked;
    private int _integration; // 0 none/done, 1 waiting for prompt, 2 injected
    private bool _sawOutput;
    private bool _lastEndedWithNewline = true;
    private int _closed;

    public TerminalSession(string id, SshConnection connection, int cols, int rows, ITerminalSink sink, bool shellIntegration, bool colorPrompt = false)
    {
        Id = id;
        Connection = connection;
        _sink = sink;
        var p = connection.Profile;
        _stream = connection.Client.CreateShellStream(p.Advanced.TerminalType, (uint)Math.Max(cols, 2), (uint)Math.Max(rows, 1), 0, 0, 64 * 1024);
        _startupCommand = string.IsNullOrWhiteSpace(p.Advanced.StartupCommand) ? null : p.Advanced.StartupCommand;
        ShellIntegrationActive = shellIntegration;

        if (shellIntegration)
        {
            _injection = ShellIntegration.BuildInjection(p.Advanced.Environment, p.X11.Enabled ? p.X11.RemoteDisplay : null, colorPrompt);
            _integration = 1;
            _quietTimer = new Timer(_ => OnQuiet(force: false));
            _deadlineTimer = new Timer(_ => OnQuiet(force: true), null, PromptWaitMax, Timeout.InfiniteTimeSpan);
        }
        else
        {
            OpenInput();
        }

        new Thread(ReadLoop) { IsBackground = true, Name = "rickssh-term-" + id, Priority = ThreadPriority.AboveNormal }.Start();
        _ = Task.Run(WriteLoop);
    }

    public string Id { get; }

    public SshConnection Connection { get; }

    public bool ShellIntegrationActive { get; }

    /// <summary>The shell's working directory, when shell integration (or the shell itself) reports it.</summary>
    public string? Cwd => _osc7.Cwd;

    public void Write(string text) => _input.Writer.TryWrite(Encoding.UTF8.GetBytes(text));

    public void Write(byte[] bytes) => _input.Writer.TryWrite(bytes);

    public void Resize(int cols, int rows)
    {
        if (Volatile.Read(ref _closed) == 0 && cols > 0 && rows > 0)
        {
            _stream.ChangeWindowSize((uint)cols, (uint)rows, 0, 0);
        }
    }

    /// <summary>The UI rendered <paramref name="chars"/> more characters.</summary>
    public void Ack(int chars)
    {
        if (Interlocked.Add(ref _unacked, -chars) <= LowWater)
        {
            _resume.Set();
        }
    }

    private void ReadLoop()
    {
        var bytes = new byte[128 * 1024];
        var chars = new char[Encoding.UTF8.GetMaxCharCount(bytes.Length)];
        var decoder = Encoding.UTF8.GetDecoder();
        var reason = "Session closed by the server.";
        try
        {
            while (true)
            {
                _resume.Wait();
                var n = _stream.Read(bytes, 0, bytes.Length);
                if (n == 0)
                {
                    // Channel closed: a normal `exit`, or the whole connection died? SSH.NET flags a
                    // dead transport a moment after the channel ends, so give it that moment.
                    Thread.Sleep(30);
                    if (!Connection.IsConnected)
                    {
                        reason = "Connection lost: the server closed the connection.";
                    }

                    break;
                }

                while (n < bytes.Length && _stream.DataAvailable)
                {
                    var m = _stream.Read(bytes, n, bytes.Length - n);
                    if (m == 0)
                    {
                        break;
                    }

                    n += m;
                }

                var c = decoder.GetChars(bytes, 0, n, chars, 0, flush: false);
                if (c > 0)
                {
                    Deliver(new string(chars, 0, c));
                }
            }
        }
        catch (ObjectDisposedException)
        {
        }
        catch (Exception ex)
        {
            reason = "Connection lost: " + ex.Message;
        }

        Close(reason);
    }

    private void Deliver(string text)
    {
        lock (_deliverLock)
        {
            if (_integration == 1)
            {
                _sawOutput = true;
                _lastEndedWithNewline = text.EndsWith('\n');
                _quietTimer!.Change(PromptQuiet, Timeout.InfiniteTimeSpan);
            }

            if (_filter.Swallowing)
            {
                text = _filter.Process(text, out var completed);
                if (completed)
                {
                    FinishIntegration(sendEnter: false);
                }
            }

            Emit(text);
        }
    }

    private void Emit(string text)
    {
        if (text.Length == 0)
        {
            return;
        }

        if (_osc7.Feed(text))
        {
            _sink.CwdChanged(Id, _osc7.Cwd!);
        }

        _sink.Output(Id, text);
        if (Interlocked.Add(ref _unacked, text.Length) > HighWater)
        {
            _resume.Reset();
            if (Volatile.Read(ref _unacked) <= LowWater)
            {
                _resume.Set(); // an ack raced us
            }
        }
    }

    /// <summary>Output went quiet: if it looks like a prompt (no trailing newline), inject.</summary>
    private void OnQuiet(bool force)
    {
        lock (_deliverLock)
        {
            if (_integration != 1 || Volatile.Read(ref _closed) != 0)
            {
                return;
            }

            if (!force && (!_sawOutput || _lastEndedWithNewline))
            {
                return;
            }

            if (!_sawOutput)
            {
                FinishIntegration(sendEnter: false); // silent server: don't type into the unknown
                return;
            }

            _integration = 2;
            _filter.BeginSwallow();
            lock (_writeLock)
            {
                var b = Encoding.UTF8.GetBytes(_injection!);
                _stream.Write(b, 0, b.Length);
                _stream.Flush();
            }

            _deadlineTimer?.Dispose();
            _injectedAt = DateTime.UtcNow;
            _markerTimer = new Timer(_ => OnMarkerTimeout(), null, MarkerTimeout, Timeout.InfiniteTimeSpan);
        }
    }

    private void FinishIntegration(bool sendEnter)
    {
        _integration = 0;
        _quietTimer?.Dispose();
        _deadlineTimer?.Dispose();
        _markerTimer?.Dispose();
        if (sendEnter)
        {
            lock (_writeLock)
            {
                _stream.WriteByte((byte)'\r');
                _stream.Flush();
            }
        }

        OpenInput();
    }

    private void OnMarkerTimeout()
    {
        lock (_deliverLock)
        {
            if (_integration == 2 && _filter.Swallowing)
            {
                if (_filter.StillEchoingInjection && DateTime.UtcNow - _injectedAt < MarkerTimeoutMax)
                {
                    _markerTimer?.Change(TimeSpan.FromMilliseconds(500), Timeout.InfiniteTimeSpan);
                    return;
                }

                Emit(_filter.Abort());
                FinishIntegration(sendEnter: true);
            }
        }
    }

    private void OpenInput()
    {
        if (_inputOpen.TrySetResult() && _startupCommand is not null)
        {
            Write(_startupCommand + "\r");
        }
    }

    private async Task WriteLoop()
    {
        try
        {
            await _inputOpen.Task.ConfigureAwait(false);
            var reader = _input.Reader;
            while (await reader.WaitToReadAsync().ConfigureAwait(false))
            {
                lock (_writeLock)
                {
                    while (reader.TryRead(out var chunk))
                    {
                        _stream.Write(chunk, 0, chunk.Length);
                    }

                    _stream.Flush();
                }
            }
        }
        catch (Exception ex) when (ex is ObjectDisposedException or ChannelClosedException or InvalidOperationException
                                       or Renci.SshNet.Common.SshException)
        {
            Close("Session closed.");
        }
    }

    private void Close(string reason)
    {
        if (Interlocked.Exchange(ref _closed, 1) != 0)
        {
            return;
        }

        _input.Writer.TryComplete();
        _inputOpen.TrySetResult();
        _resume.Set();
        _quietTimer?.Dispose();
        _deadlineTimer?.Dispose();
        _markerTimer?.Dispose();
        try
        {
            _stream.Dispose();
        }
        catch
        {
        }

        _sink.Closed(Id, reason);
    }

    public void Dispose() => Close("Closed.");

    /// <summary>Ends the session with a reason the UI shows (and uses to decide on auto-reconnect).</summary>
    public void Abort(string reason) => Close(reason);
}
