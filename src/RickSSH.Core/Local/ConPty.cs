using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using Microsoft.Win32.SafeHandles;
using RickSSH.Core.Terminal;

namespace RickSSH.Core.Local;

/// <summary>A program running in a Windows pseudo console (ConPTY), as Windows Terminal does.</summary>
[SupportedOSPlatform("windows10.0.17763")]
internal sealed class ConPty : ITerminalChannel
{
    private readonly FileStream _input;
    private readonly FileStream _output;
    private readonly IntPtr _process;
    private readonly RegisteredWaitHandle _exitWait;
    private readonly ManualResetEvent _exited;
    private readonly object _gate = new();
    private IntPtr _console;
    private volatile bool _disposed;

    public ConPty(string commandLine, string folder, int cols, int rows)
    {
        SafeFileHandle? inRead = null, inWrite = null, outRead = null, outWrite = null;
        var attributes = IntPtr.Zero;
        var attributesReady = false;
        try
        {
            Check(CreatePipe(out inRead, out inWrite, IntPtr.Zero, 0));
            Check(CreatePipe(out outRead, out outWrite, IntPtr.Zero, 0));
            Marshal.ThrowExceptionForHR(CreatePseudoConsole(Size(cols, rows), inRead, outWrite, 0, out _console));

            var size = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref size); // only asks for the size
            attributes = Marshal.AllocHGlobal(size);
            Check(InitializeProcThreadAttributeList(attributes, 1, 0, ref size));
            attributesReady = true;
            Check(UpdateProcThreadAttribute(attributes, 0, ProcThreadAttributePseudoConsole, _console, IntPtr.Size, IntPtr.Zero, IntPtr.Zero));

            var startup = new StartupInfoEx { AttributeList = attributes };
            startup.Info.Size = Marshal.SizeOf<StartupInfoEx>();
            // Empty standard handles: otherwise a shell started from an app with redirected output would write there.
            startup.Info.Flags = StartfUseStdHandles;
            Check(CreateProcessW(null, new System.Text.StringBuilder(commandLine), IntPtr.Zero, IntPtr.Zero, false,
                ExtendedStartupInfoPresent, IntPtr.Zero, folder, ref startup, out var process));
            CloseHandle(process.Thread);
            _process = process.Process;
        }
        catch
        {
            if (_console != IntPtr.Zero)
            {
                outRead?.Dispose(); // nobody will read: closing must not wait for it
                ClosePseudoConsole(_console);
            }

            inWrite?.Dispose();
            outRead?.Dispose();
            throw;
        }
        finally
        {
            // The pseudo console has its own copies.
            inRead?.Dispose();
            outWrite?.Dispose();
            if (attributesReady)
            {
                DeleteProcThreadAttributeList(attributes);
            }

            Marshal.FreeHGlobal(attributes);
        }

        _input = new FileStream(inWrite, FileAccess.Write, 0);
        _output = new FileStream(outRead, FileAccess.Read, 0);

        // The output pipe stays open after the shell ends: closing the console is what ends it (after its last output).
        _exited = new ManualResetEvent(false) { SafeWaitHandle = new SafeWaitHandle(_process, ownsHandle: true) };
        _exitWait = ThreadPool.RegisterWaitForSingleObject(_exited, (_, _) => CloseConsole(), null, Timeout.Infinite, executeOnlyOnce: true);
    }

    public bool DataAvailable => !_disposed && PeekNamedPipe(_output.SafeFileHandle, IntPtr.Zero, 0, IntPtr.Zero, out var n, IntPtr.Zero) && n > 0;

    public int Read(byte[] buffer, int offset, int count)
    {
        while (true)
        {
            int n;
            try
            {
                n = _output.Read(buffer, offset, count);
            }
            catch (IOException)
            {
                n = 0; // broken pipe: the console closed
            }

            if (n == 0)
            {
                _output.Dispose();
                return 0;
            }

            // After Dispose only drain: before Windows 11 24H2 closing the console waits until its output is read.
            if (!_disposed)
            {
                return n;
            }
        }
    }

    public void Write(byte[] buffer, int offset, int count)
    {
        try
        {
            _input.Write(buffer, offset, count);
        }
        catch (IOException)
        {
            // The shell is ending; the reader reports it.
        }
    }

    public void Flush()
    {
    }

    public void Resize(int cols, int rows)
    {
        lock (_gate)
        {
            if (_console != IntPtr.Zero)
            {
                ResizePseudoConsole(_console, Size(cols, rows));
            }
        }
    }

    /// <summary>Ends the shell (like closing a console window). Closing can wait for the reader, so not on the caller's thread.</summary>
    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        ThreadPool.QueueUserWorkItem(_ =>
        {
            CloseConsole();
            _exitWait.Unregister(null);
            _exited.Dispose();
            _input.Dispose();
        });
    }

    private void CloseConsole()
    {
        IntPtr console;
        lock (_gate)
        {
            console = _console;
            _console = IntPtr.Zero;
        }

        if (console != IntPtr.Zero)
        {
            ClosePseudoConsole(console);
        }
    }

    private static Coord Size(int cols, int rows) => new() { X = (short)Math.Clamp(cols, 2, short.MaxValue), Y = (short)Math.Clamp(rows, 1, short.MaxValue) };

    private static void Check(bool ok)
    {
        if (!ok)
        {
            throw new Win32Exception();
        }
    }

    private const uint ExtendedStartupInfoPresent = 0x00080000;
    private const int StartfUseStdHandles = 0x100;
    private static readonly IntPtr ProcThreadAttributePseudoConsole = 0x00020016;

    [StructLayout(LayoutKind.Sequential)]
    private struct Coord
    {
        public short X, Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfo
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags;
        public short ShowWindow, Reserved2Size;
        public IntPtr Reserved2, StdInput, StdOutput, StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public StartupInfo Info;
        public IntPtr AttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CreatePipe(out SafeFileHandle read, out SafeFileHandle write, IntPtr attributes, int size);

    [DllImport("kernel32.dll")]
    private static extern int CreatePseudoConsole(Coord size, SafeFileHandle input, SafeFileHandle output, uint flags, out IntPtr console);

    [DllImport("kernel32.dll")]
    private static extern int ResizePseudoConsole(IntPtr console, Coord size);

    [DllImport("kernel32.dll")]
    private static extern void ClosePseudoConsole(IntPtr console);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref IntPtr size);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, IntPtr size, IntPtr previous, IntPtr returnSize);

    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateProcessW(string? application, System.Text.StringBuilder commandLine, IntPtr processAttributes, IntPtr threadAttributes,
        bool inheritHandles, uint flags, IntPtr environment, string? folder, ref StartupInfoEx startup, out ProcessInformation process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool PeekNamedPipe(SafeFileHandle pipe, IntPtr buffer, int size, IntPtr read, out int available, IntPtr left);

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
}
