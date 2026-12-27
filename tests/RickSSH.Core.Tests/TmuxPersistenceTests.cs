using RickSSH.Core.Terminal;

namespace RickSSH.Core.Tests;

public class TmuxPersistenceTests
{
    [Fact]
    public void Names_are_stable_per_session_and_terminal()
    {
        Assert.Equal("rk-abc123-1", TmuxPersistence.SessionName("abc123", 1));
        Assert.Equal("rk-abc123-2", TmuxPersistence.SessionName("abc123", 2));
        Assert.Equal("rk-ab-1", TmuxPersistence.SessionName("a'; b", 0)); // nothing a shell would interpret
    }

    [Fact]
    public void The_injected_line_stays_one_line_and_quotes_the_startup_command()
    {
        var script = TmuxPersistence.BuildScript("rk-a-1", 120, 30, "echo 'hi'\ntop", [new("APP_ENV", "it's prod")]);
        var line = ShellIntegration.BuildInjection(null, null, persistent: script);
        Assert.DoesNotContain('\n', line);
        Assert.Single(line.Split('\r', StringSplitOptions.RemoveEmptyEntries));
        Assert.Contains("send-keys -t '=rk-a-1:' -l 'echo '\\''hi'\\'' top'", line);
        Assert.Contains("set-environment -g APP_ENV 'it'\\''s prod'", line);
        Assert.Contains("new-session -d -s rk-a-1 -x 120 -y 30", line);
    }

    [Fact]
    public void Without_persistence_the_line_does_not_mention_tmux() =>
        Assert.DoesNotContain("tmux", ShellIntegration.BuildInjection(null, null));

    [Fact]
    public void The_filter_tells_tmux_from_a_plain_shell()
    {
        var plain = new ShellIntegrationFilter();
        plain.BeginSwallow();
        plain.Process(" printf '\\033]777;rickssh-tmux\\007'" + ShellIntegration.ReadyMarker + "$ ", out _);
        Assert.False(plain.Persistent); // only the echo of the line, not the marker itself

        var tmux = new ShellIntegrationFilter();
        tmux.BeginSwallow();
        Assert.Equal("\r\u001b[K$ ", tmux.Process(TmuxPersistence.Marker + ShellIntegration.ReadyMarker + "$ ", out var done));
        Assert.True(done);
        Assert.True(tmux.Persistent);
    }
}
