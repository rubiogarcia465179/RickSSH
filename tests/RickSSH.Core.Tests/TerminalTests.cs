using RickSSH.Core.Sftp;
using RickSSH.Core.Terminal;

namespace RickSSH.Core.Tests;

public class TerminalTests
{
    [Fact]
    public void Osc7_reports_directory_with_bel_or_st_terminator()
    {
        var t = new Osc7Tracker();
        Assert.True(t.Feed("ls\r\n\u001b]7;file://web1/home/rick/my%20dir\u0007$ "));
        Assert.Equal("/home/rick/my dir", t.Cwd);
        Assert.True(t.Feed("\u001b]7;file://web1/var/log\u001b\\"));
        Assert.Equal("/var/log", t.Cwd);
        Assert.False(t.Feed("\u001b]7;file://web1/var/log\u0007")); // unchanged
    }

    [Fact]
    public void Osc7_survives_being_split_across_reads()
    {
        var t = new Osc7Tracker();
        Assert.False(t.Feed("output\u001b"));
        Assert.False(t.Feed("]7;file://h/et"));
        Assert.True(t.Feed("c\u0007prompt"));
        Assert.Equal("/etc", t.Cwd);
    }

    [Fact]
    public void Osc7_ignores_other_sequences()
    {
        var t = new Osc7Tracker();
        Assert.False(t.Feed("\u001b]0;title\u0007\u001b[31mred\u001b[0m"));
        Assert.Null(t.Cwd);
    }

    [Fact]
    public void Filter_hides_injection_echo_until_marker_then_clears_prompt_line()
    {
        var f = new ShellIntegrationFilter();
        f.BeginSwallow();
        Assert.Equal("", f.Process(" __rk_osc7(){ ... }\r\n", out var done1));
        Assert.False(done1);
        var shown = f.Process("\u001b]777;rickssh-ready\u0007\u001b]7;file://h/root\u0007root@h:~# ", out var done2);
        Assert.True(done2);
        Assert.Equal("\r\u001b[K\u001b]7;file://h/root\u0007root@h:~# ", shown);
        Assert.Equal("after", f.Process("after", out _));
    }

    [Fact]
    public void Late_marker_keeps_waiting_while_only_the_injection_echo_came_back()
    {
        var f = new ShellIntegrationFilter();
        f.BeginSwallow();
        Assert.True(f.StillEchoingInjection); // nothing back yet: slow link
        f.Process(" __rk_osc7(){ printf", out _);
        Assert.True(f.StillEchoingInjection); // the shell is echoing our line

        var menu = new ShellIntegrationFilter();
        menu.BeginSwallow();
        menu.Process("Select an option [1-3]: ", out _);
        Assert.False(menu.StillEchoingInjection); // something else answered: give up
    }

    [Fact]
    public void Filter_handles_marker_split_across_chunks()
    {
        var f = new ShellIntegrationFilter();
        f.BeginSwallow();
        Assert.Equal("", f.Process("echo\u001b]777;ricks", out _));
        Assert.Equal("\r\u001b[K$ ", f.Process("sh-ready\u0007$ ", out var done));
        Assert.True(done);
    }

    [Fact]
    public void Injection_is_one_line_kept_out_of_history_and_quotes_values()
    {
        var s = ShellIntegration.BuildInjection(new Dictionary<string, string> { ["APP_ENV"] = "it's prod", ["bad name"] = "x" }, 10);
        Assert.StartsWith(" ", s);
        Assert.EndsWith("\r", s);
        Assert.Single(s.Split('\r', StringSplitOptions.RemoveEmptyEntries));
        Assert.DoesNotContain('\n', s);
        Assert.Contains("export DISPLAY=localhost:10.0;", s);
        Assert.Contains("export APP_ENV='it'\\''s prod';", s);
        Assert.DoesNotContain("bad name", s);
    }

    [Fact]
    public void Pasted_text_is_not_left_highlighted()
    {
        var s = ShellIntegration.BuildInjection(null, null);
        Assert.Contains("zle_highlight+=(paste:none);", s);
        Assert.Contains("bind 'set enable-active-region off' 2>/dev/null;", s);
    }

    [Theory]
    [InlineData("SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13", true)]
    [InlineData("SSH-2.0-OpenSSH_for_Windows_9.5", false)]
    [InlineData("SSH-2.0-Cisco-1.25", false)]
    [InlineData("SSH-2.0-dropbear_2022.83", false)]
    public void Auto_mode_only_targets_unix_openssh(string version, bool expected) =>
        Assert.Equal(expected, ShellIntegration.AutoEnabled(version));

    [Theory]
    [InlineData("/home/rick", "a.txt", "/home/rick/a.txt")]
    [InlineData("/", "etc", "/etc")]
    [InlineData("/x/", "y", "/x/y")]
    [InlineData("/x", "/abs", "/abs")]
    public void Remote_paths_combine_posix_style(string dir, string name, string expected) =>
        Assert.Equal(expected, RemotePath.Combine(dir, name));

    [Theory]
    [InlineData("/home/rick/a.txt", "/home/rick", "a.txt")]
    [InlineData("/etc/", "/", "etc")]
    [InlineData("/", "/", "")]
    public void Remote_parent_and_name(string path, string parent, string name)
    {
        Assert.Equal(parent, RemotePath.Parent(path));
        Assert.Equal(name, RemotePath.Name(path));
    }

    [Fact]
    public void Remote_names_are_made_safe_for_windows() =>
        Assert.Equal("a_b_c_.log", TransferManager.SafeLocalName("a:b*c?.log"));
}

public class PromptColourTests
{
    [Fact]
    public void Colourless_prompts_get_colours_only_when_asked()
    {
        var off = ShellIntegration.BuildInjection(null, null);
        var on = ShellIntegration.BuildInjection(null, null, colorPrompt: true);
        Assert.DoesNotContain("PROMPT='", off);
        Assert.Contains("PROMPT='" + ShellIntegration.ZshColorPrompt + "'", on);
        Assert.Contains("PS1='" + ShellIntegration.BashColorPrompt + "'", on);
        // Prompts that already have colours are left alone.
        Assert.Contains("*%F*|*%K*", on);
        Assert.Contains("*'\\['*", on);
        Assert.Single(on.Split('\r', StringSplitOptions.RemoveEmptyEntries));
    }
}
