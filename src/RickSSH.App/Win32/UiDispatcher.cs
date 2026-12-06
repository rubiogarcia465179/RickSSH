using System.Collections.Concurrent;
using System.Diagnostics;

namespace RickSSH.App.Win32;

/// <summary>
/// Work queued for the UI thread (terminal output to post to the page, async continuations), run
/// by the message loop between window messages. Three levels, like WPF's dispatcher priorities:
/// urgent first, then normal, background only when nothing else waits. Work runs in short slices
/// so keystrokes and mouse input are never starved by a flood of output.
/// </summary>
internal sealed class UiDispatcher
{
    private const uint WM_RUN = Native.WM_APP + 1;
    private static readonly long Slice = Stopwatch.Frequency / 125; // 8 ms

    private readonly ConcurrentQueue<Action> _urgent = new(), _normal = new(), _background = new();
    private readonly AutoResetEvent _wake = new(false);
    private readonly int _threadId = Environment.CurrentManagedThreadId;
    private IntPtr _hwnd;
    private int _posted;

    public bool IsUiThread => Environment.CurrentManagedThreadId == _threadId;

    /// <summary>Wakes the main loop when work arrives.</summary>
    public IntPtr WakeHandle => _wake.SafeWaitHandle.DangerousGetHandle();

    /// <summary>
    /// The window that also receives a message when work arrives, so queued work keeps running
    /// inside modal loops (moving or resizing the window, file dialogs, message boxes).
    /// </summary>
    public void Attach(IntPtr hwnd) => _hwnd = hwnd;

    public void Post(Action action, bool urgent = false) => Enqueue(urgent ? _urgent : _normal, action);

    public void PostBackground(Action action) => Enqueue(_background, action);

    public Task<T> InvokeAsync<T>(Func<T> work)
    {
        if (IsUiThread)
        {
            return Task.FromResult(work());
        }

        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() =>
        {
            try
            {
                tcs.SetResult(work());
            }
            catch (Exception ex)
            {
                tcs.SetException(ex);
            }
        });
        return tcs.Task;
    }

    private void Enqueue(ConcurrentQueue<Action> queue, Action action)
    {
        queue.Enqueue(action);
        _wake.Set();
        if (_hwnd != IntPtr.Zero && Interlocked.Exchange(ref _posted, 1) == 0)
        {
            Native.PostMessage(_hwnd, WM_RUN, 0, 0);
        }
    }

    /// <summary>Runs queued work for one slice. Returns true when work is left.</summary>
    public bool RunSlice()
    {
        var end = Stopwatch.GetTimestamp() + Slice;
        while (Stopwatch.GetTimestamp() < end)
        {
            if (!_urgent.TryDequeue(out var a) && !_normal.TryDequeue(out a) && !_background.TryDequeue(out a))
            {
                return false;
            }

            Run(a);
        }

        return HasWork;
    }

    private bool HasWork => !_urgent.IsEmpty || !_normal.IsEmpty || !_background.IsEmpty;

    /// <summary>Window procedure part: returns true when it handled the message.</summary>
    public bool HandleMessage(uint msg)
    {
        if (msg == WM_RUN)
        {
            Interlocked.Exchange(ref _posted, 0);
            if (RunSlice())
            {
                ContinueLater();
            }

            return true;
        }

        if (msg == Native.WM_TIMER)
        {
            Native.KillTimer(_hwnd, 1);
            if (RunSlice())
            {
                ContinueLater();
            }

            return true;
        }

        return false;
    }

    // Posted messages come before input in Windows' queue: when input is waiting, continue on a
    // timer (which comes after input) instead, so typing always gets through.
    private void ContinueLater()
    {
        if ((Native.GetQueueStatus(Native.QS_INPUT) >> 16) != 0)
        {
            Native.SetTimer(_hwnd, 1, 1, IntPtr.Zero);
        }
        else if (Interlocked.Exchange(ref _posted, 1) == 0)
        {
            Native.PostMessage(_hwnd, WM_RUN, 0, 0);
        }
    }

    private static void Run(Action a)
    {
        try
        {
            a();
        }
        catch (Exception ex)
        {
            Program.ShowError(ex);
        }
    }

    /// <summary>Async continuations on the UI thread resume through the queue.</summary>
    public sealed class Context(UiDispatcher ui) : SynchronizationContext
    {
        public override void Post(SendOrPostCallback d, object? state) => ui.Post(() => d(state));

        public override void Send(SendOrPostCallback d, object? state)
        {
            if (ui.IsUiThread)
            {
                d(state);
            }
            else
            {
                ui.InvokeAsync(() =>
                {
                    d(state);
                    return true;
                }).GetAwaiter().GetResult();
            }
        }

        public override SynchronizationContext CreateCopy() => this;
    }
}
