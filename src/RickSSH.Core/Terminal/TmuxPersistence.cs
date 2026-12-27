using System.Text;

namespace RickSSH.Core.Terminal;

/// <summary>
/// Sessions that survive a lost connection: the shell runs inside tmux on the server, so whatever
/// is running keeps going and the next connection picks it up. RickSSH uses its own tmux server
/// (<c>-L rickssh</c>) without your configuration, so your own tmux sessions are never touched, and
/// makes it invisible: no status bar, no prefix key, and no alternate screen, so scrollback, search
/// and selection work as in any other terminal. Nothing is written to the server's disk.
/// </summary>
public static class TmuxPersistence
{
    /// <summary>Printed just before the shell is replaced by tmux: tells it apart from "tmux is missing".</summary>
    public const string Marker = "\u001b]777;rickssh-tmux\u0007";

    // -u: UTF-8 even when the login has no locale. The config file is replaced by none.
    private const string Tmux = "tmux -u -L rickssh -f /dev/null";

    /// <summary>The same terminal of the same saved session always gets the same name, also after restarting the app.</summary>
    public static string SessionName(string profileId, int slot) =>
        "rk-" + string.Concat(profileId.Where(char.IsAsciiLetterOrDigit)) + "-" + Math.Max(1, slot);

    /// <summary>
    /// Shell code (bash and zsh) that ends up in tmux, or carries on in the plain shell when tmux is
    /// missing. The start-up command runs only when the tmux session is new: on a reconnect it would
    /// be typed into whatever is running there.
    /// </summary>
    public static string BuildScript(string name, int cols, int rows, string? startupCommand, IEnumerable<KeyValuePair<string, string>> environment)
    {
        var target = $"'={name}'"; // quoted: zsh expands a leading =
        var sb = new StringBuilder();
        // A function, not a variable: zsh does not split variables into words.
        sb.Append(" __rk_t(){ command ").Append(Tmux).Append(" \"$@\"; };");
        sb.Append(" if command -v tmux >/dev/null 2>&1 && [ -z \"$TMUX\" ]; then");
        // The options must be there before the first session starts, and a server without sessions exits.
        sb.Append(" __rk_t start-server \\; set-option -gq exit-empty off \\; set-option -gq default-terminal screen-256color")
            .Append(" \\; set-option -gq terminal-overrides 'xterm*:smcup@:rmcup@:Tc' \\; set-option -gq status off")
            .Append(" \\; set-option -gq prefix None \\; set-option -gq prefix2 None \\; set-option -gq escape-time 10")
            .Append(" \\; set-option -gq focus-events on \\; set-option -gq set-clipboard on")
            // Shift+Enter and friends (tmux 3.2 and newer; -q: older ones ignore it).
            .Append(" \\; set-option -gq extended-keys on \\; set-option -gq 'terminal-features[90]' 'xterm*:extkeys' >/dev/null 2>&1;");
        foreach (var (k, v) in environment)
        {
            sb.Append(" __rk_t set-environment -g ").Append(k).Append(' ').Append(ShellIntegration.Quote(v)).Append(" 2>/dev/null;");
        }

        sb.Append(" if ! __rk_t has-session -t ").Append(target).Append(" 2>/dev/null; then __rk_t new-session -d -s ").Append(name)
            .Append(" -x ").Append(Math.Max(cols, 2)).Append(" -y ").Append(Math.Max(rows, 1)).Append(" 2>/dev/null;");
        if (!string.IsNullOrWhiteSpace(startupCommand))
        {
            var command = string.Join(' ', startupCommand.Split(['\r', '\n', '\t'], StringSplitOptions.RemoveEmptyEntries));
            sb.Append(" __rk_t send-keys -t '=").Append(name).Append(":' -l ").Append(ShellIntegration.Quote(command))
                .Append("; __rk_t send-keys -t '=").Append(name).Append(":' Enter;");
        }

        sb.Append(" fi; __rk_t set-option -gq exit-empty on 2>/dev/null;");
        // -d: a dead connection the server has not noticed yet would still hold the session.
        sb.Append(" if __rk_t has-session -t ").Append(target).Append(" 2>/dev/null; then")
            .Append(" printf '\\033]777;rickssh-tmux\\007\\033]777;rickssh-ready\\007';")
            .Append(" exec ").Append(Tmux).Append(" attach-session -d -t ").Append(target).Append("; fi; fi;");
        return sb.ToString();
    }

    /// <summary>Prints the folder of the session's shell. It runs on its own channel, where PATH can be shorter.</summary>
    public static string CwdCommand(string name) => WithPath($"display-message -p -t '={name}:' '#{{pane_current_path}}'");

    /// <summary>Ends the session and what runs in it.</summary>
    public static string KillCommand(string name) => WithPath($"kill-session -t '={name}'");

    private static string WithPath(string command) =>
        $"PATH=\"$PATH:/usr/local/bin:/opt/homebrew/bin\"; export PATH; {Tmux} {command}";
}
