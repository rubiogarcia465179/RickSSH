using System.Text;

namespace RickSSH.Core.Terminal;

/// <summary>
/// Optional in-memory shell integration. After the first prompt, RickSSH types one line into the
/// shell that makes it report its working directory (OSC 7) on every prompt, so dropped or pasted
/// files land in the folder you are in. Nothing is written to the server's disk, the line starts
/// with a space (kept out of history by the common HISTCONTROL=ignorespace/ignoreboth), and its
/// echo is hidden by <see cref="ShellIntegrationFilter"/>.
/// <para>It also stops bash 5.1+ and zsh 5.1+ from highlighting pasted text until the next key press, so a
/// paste looks finished at once (bash: <c>enable-active-region off</c>; zsh: <c>zle_highlight+=(paste:none)</c>).
/// Bracketed paste itself stays on, so a pasted command still doesn't run until Enter.</para>
/// </summary>
public static class ShellIntegration
{
    public const string ReadyMarker = "\u001b]777;rickssh-ready\u0007";

    /// <summary>zsh prompt used when the server's has no colours (macOS default shape: "user@host dir %").</summary>
    public const string ZshColorPrompt = "%B%F{green}%n@%m%f%b %B%F{blue}%1~%f%b %# ";

    /// <summary>bash prompt used when the server's has no colours (Debian/Ubuntu shape: "user@host:dir$").</summary>
    public const string BashColorPrompt = "\\[\\e[1;32m\\]\\u@\\h\\[\\e[0m\\]:\\[\\e[1;34m\\]\\w\\[\\e[0m\\]\\$ ";

    /// <param name="colorPrompt">
    /// Give a colourless prompt (macOS zsh, root on Ubuntu, RHEL...) colours: user@host in green, which the
    /// terminal theme's prompt colour replaces, and the folder in blue. Prompts that already have colours
    /// are left alone. Like the rest, it only lives in this shell's memory.
    /// </param>
    /// <param name="persistent">Script that moves the shell into tmux (<see cref="TmuxPersistence.BuildScript"/>), or null.</param>
    public static string BuildInjection(IReadOnlyDictionary<string, string>? environment, int? x11Display, bool colorPrompt = false, string? persistent = null)
    {
        var sb = new StringBuilder(" ");
        sb.Append("__rk_osc7(){ printf '\\033]7;file://%s%s\\033\\\\' \"${HOSTNAME:-$HOST}\" \"$PWD\"; };");
        sb.Append(" if [ -n \"$ZSH_VERSION\" ]; then precmd_functions+=(__rk_osc7); zle_highlight+=(paste:none);");
        if (colorPrompt)
        {
            sb.Append(" case \"$PROMPT\" in *%F*|*%K*|*'%{'*|*$'\\e'*) ;; *) PROMPT='").Append(ZshColorPrompt).Append("';; esac;");
        }

        sb.Append(" elif [ -n \"$BASH_VERSION\" ]; then PROMPT_COMMAND=\"__rk_osc7${PROMPT_COMMAND:+;$PROMPT_COMMAND}\";");
        sb.Append(" bind 'set enable-active-region off' 2>/dev/null;");
        if (colorPrompt)
        {
            sb.Append(" case \"$PS1\" in *'\\['*|*'\\e'*|*'\\033'*|*$'\\e'*) ;; *) PS1='").Append(BashColorPrompt).Append("';; esac;");
        }

        sb.Append(" fi;");
        if (x11Display is { } d)
        {
            sb.Append(" export DISPLAY=localhost:").Append(d).Append(".0;");
        }

        if (environment is not null)
        {
            foreach (var (k, v) in environment)
            {
                if (IsValidName(k))
                {
                    sb.Append(" export ").Append(k).Append('=').Append(Quote(v)).Append(';');
                }
            }
        }

        sb.Append(persistent);
        sb.Append(" printf '\\033]777;rickssh-ready\\007'");
        if (persistent is not null)
        {
            // Only reached when the shell was not replaced by tmux.
            sb.Append("; printf '\\033[2m[tmux is not available on this server: this session ends if the connection drops]\\033[0m\\n'");
        }

        sb.Append('\r');
        return sb.ToString();
    }

    /// <summary>Auto mode: OpenSSH on a Unix-like server. Network gear and Windows shells are left alone.</summary>
    public static bool AutoEnabled(string serverVersion) =>
        serverVersion.Contains("OpenSSH", StringComparison.OrdinalIgnoreCase)
        && !serverVersion.Contains("Windows", StringComparison.OrdinalIgnoreCase);

    internal static string Quote(string v) => "'" + v.Replace("'", "'\\''") + "'";

    internal static bool IsValidName(string k) =>
        k.Length > 0 && (char.IsAsciiLetter(k[0]) || k[0] == '_') && k.All(c => char.IsAsciiLetterOrDigit(c) || c == '_');
}

/// <summary>Hides the injected line's echo: swallows output until the ready marker arrives.</summary>
public sealed class ShellIntegrationFilter
{
    private const int MaxHeld = 64 * 1024;
    private readonly StringBuilder _held = new();

    public bool Swallowing { get; private set; }

    /// <summary>The shell was replaced by tmux (<see cref="TmuxPersistence"/>).</summary>
    public bool Persistent { get; private set; }

    /// <summary>
    /// The marker is late, but the shell is still busy with the injected line: nothing came back yet
    /// (slow link, e.g. right after the PC wakes up) or what came back is its echo. Showing the held
    /// output now would print that echo as junk, so it is worth waiting longer.
    /// </summary>
    public bool StillEchoingInjection
    {
        get
        {
            if (_held.Length == 0)
            {
                return true;
            }

            var held = _held.ToString();
            return held.Contains("__rk_", StringComparison.Ordinal) || held.Contains("precmd_functions", StringComparison.Ordinal)
                || held.Contains("PROMPT_COMMAND", StringComparison.Ordinal) || held.Contains("rickssh-ready", StringComparison.Ordinal);
        }
    }

    public void BeginSwallow()
    {
        _held.Clear();
        Swallowing = true;
    }

    /// <summary>Returns what should be shown now. <paramref name="completed"/> is true when the marker was seen.</summary>
    public string Process(string chunk, out bool completed)
    {
        completed = false;
        if (!Swallowing)
        {
            return chunk;
        }

        _held.Append(chunk);
        var all = _held.ToString();
        var i = all.IndexOf(ShellIntegration.ReadyMarker, StringComparison.Ordinal);
        if (i < 0)
        {
            if (_held.Length > MaxHeld)
            {
                completed = true;
                return Abort();
            }

            return "";
        }

        Swallowing = false;
        completed = true;
        Persistent = all.AsSpan(0, i).Contains(TmuxPersistence.Marker, StringComparison.Ordinal);
        _held.Clear();
        // Wipe the prompt line that was on screen before the injection; the shell draws a new one.
        return "\r\u001b[K" + all[(i + ShellIntegration.ReadyMarker.Length)..];
    }

    /// <summary>Marker never came (unsupported shell): drop the junk, keep the screen clean.</summary>
    public string Abort()
    {
        Swallowing = false;
        _held.Clear();
        return "\r\u001b[K";
    }
}
