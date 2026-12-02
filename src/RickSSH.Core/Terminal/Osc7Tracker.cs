namespace RickSSH.Core.Terminal;

/// <summary>
/// Follows the shell's working directory from OSC 7 sequences (ESC ] 7 ; file://host/path BEL|ST)
/// in the output stream. Handles sequences split across reads.
/// </summary>
public sealed class Osc7Tracker
{
    private const string Start = "\u001b]7;";
    private const int MaxPending = 4096;
    private string _pending = "";

    public string? Cwd { get; private set; }

    /// <summary>Scans a chunk; returns true when the directory changed.</summary>
    public bool Feed(string chunk)
    {
        // Fast path: almost every chunk has no OSC 7 and no pending prefix. IndexOf is vectorized.
        if (_pending.Length == 0 && chunk.IndexOf(Start, StringComparison.Ordinal) < 0 && !EndsWithPrefix(chunk))
        {
            return false;
        }

        var text = _pending.Length > 0 ? _pending + chunk : chunk;
        _pending = "";
        var changed = false;
        var pos = 0;
        while (true)
        {
            var s = text.IndexOf(Start, pos, StringComparison.Ordinal);
            if (s < 0)
            {
                if (EndsWithPrefix(text))
                {
                    _pending = text[(text.LastIndexOf('\u001b'))..];
                }

                break;
            }

            var bodyStart = s + Start.Length;
            var bel = text.IndexOf('\u0007', bodyStart);
            var st = text.IndexOf("\u001b\\", bodyStart, StringComparison.Ordinal);
            var end = bel < 0 ? st : st < 0 ? bel : Math.Min(bel, st);
            if (end < 0)
            {
                var rest = text[s..];
                _pending = rest.Length <= MaxPending ? rest : "";
                break;
            }

            if (Parse(text[bodyStart..end]) is { } dir && dir != Cwd)
            {
                Cwd = dir;
                changed = true;
            }

            pos = end + 1;
        }

        return changed;
    }

    internal static string? Parse(string body)
    {
        if (!body.StartsWith("file://", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var slash = body.IndexOf('/', 7);
        if (slash < 0)
        {
            return null;
        }

        try
        {
            return Uri.UnescapeDataString(body[slash..]);
        }
        catch (UriFormatException)
        {
            return body[slash..];
        }
    }

    private static bool EndsWithPrefix(string s)
    {
        var esc = s.LastIndexOf('\u001b');
        if (esc < 0 || s.Length - esc >= Start.Length)
        {
            return false;
        }

        return Start.StartsWith(s[esc..], StringComparison.Ordinal);
    }
}
