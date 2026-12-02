using System.Text;

namespace RickSSH.Host;

/// <summary>
/// Moves terminal output from reader threads to WebView2 (which only accepts calls on the UI
/// thread). At most one UI-thread callback is queued at a time; it drains every terminal's
/// pending text in one go. Idle: a keystroke echo is posted within one UI-thread hop.
/// Busy: output from many reads coalesces into a few large messages instead of thousands.
/// </summary>
internal sealed class OutputHub
{
    private readonly IHostPlatform _ui;
    private readonly Action<string> _post;
    private readonly object _gate = new();
    private readonly Dictionary<string, StringBuilder> _pending = new();
    private readonly List<string> _batch = new();
    private bool _scheduled;

    public OutputHub(IHostPlatform ui, Action<string> post)
    {
        _ui = ui;
        _post = post;
    }

    /// <summary>Most text one terminal may post per UI turn; the rest waits for the next turn.</summary>
    private const int SliceChars = 256 * 1024;

    public void Enqueue(string terminalId, string text)
    {
        lock (_gate)
        {
            if (!_pending.TryGetValue(terminalId, out var sb))
            {
                _pending[terminalId] = sb = new StringBuilder(text.Length);
            }

            sb.Append(text);
            if (_scheduled)
            {
                return;
            }

            _scheduled = true;
        }

        // Not "urgent": the UI thread also delivers keystrokes, and a flood of output must not
        // starve them. When idle this still runs immediately.
        _ui.RunOnUi(Drain, urgent: false);
    }

    public void Forget(string terminalId)
    {
        lock (_gate)
        {
            _pending.Remove(terminalId);
        }
    }

    private void Drain()
    {
        bool more = false;
        lock (_gate)
        {
            // Small frames (keystroke echoes, prompts) go first; big ones are cut into slices so
            // every terminal gets a turn.
            foreach (var (id, sb) in _pending.Where(kv => kv.Value.Length > 0).OrderBy(kv => kv.Value.Length))
            {
                var take = Math.Min(sb.Length, SliceChars);
                // Never split a UTF-16 surrogate pair across frames.
                if (take < sb.Length && char.IsHighSurrogate(sb[take - 1]))
                {
                    take--;
                }

                _batch.Add(string.Create(id.Length + take + 3, (id, sb, take), static (span, s) =>
                {
                    span[0] = '\u0001';
                    span[1] = 'o';
                    s.id.AsSpan().CopyTo(span[2..]);
                    span[2 + s.id.Length] = '\u0001';
                    s.sb.CopyTo(0, span[(3 + s.id.Length)..], s.take);
                }));
                sb.Remove(0, take);
                more |= sb.Length > 0;
            }

            _scheduled = more;
        }

        foreach (var frame in _batch)
        {
            _post(frame);
        }

        _batch.Clear();
        if (more)
        {
            _ui.RunOnUi(Drain, urgent: false);
        }
    }
}
