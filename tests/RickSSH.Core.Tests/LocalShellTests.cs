using System.Text;
using RickSSH.Core.Local;
using RickSSH.Core.Profiles;
using RickSSH.Core.Terminal;

namespace RickSSH.Core.Tests;

public class LocalShellTests
{
    [Theory]
    [InlineData("Ubuntu", true)]
    [InlineData("Ubuntu-24.04", true)]
    [InlineData("My Distro", false)]
    [InlineData("docker-desktop-data", false)]
    [InlineData("a\" & calc \"", false)]
    [InlineData("Ubuntu\n", false)]
    [InlineData("-e", false)]
    public void Only_plain_distro_names_reach_a_command_line(string name, bool usable) => Assert.Equal(usable, LocalShells.IsUsable(name));

    [Fact]
    public void A_local_shell_is_never_saved_as_a_session()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        Assert.Throws<ArgumentException>(() => store.Upsert(new SessionProfile { Host = "This PC", LocalShell = "cmd" }));
        Assert.Throws<InvalidOperationException>(() => LocalShells.Get("calc.exe"));
    }

    private sealed class Sink : ITerminalSink
    {
        private readonly StringBuilder _text = new();
        public readonly TaskCompletionSource<string> Ended = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public void Output(string terminalId, string text)
        {
            lock (_text)
            {
                _text.Append(text);
            }
        }

        public void CwdChanged(string terminalId, string cwd)
        {
        }

        public void Closed(string terminalId, string reason) => Ended.TrySetResult(reason);

        public async Task<bool> Shows(string what)
        {
            for (var i = 0; i < 200 && !Ended.Task.IsCompleted; i++)
            {
                lock (_text)
                {
                    if (_text.ToString().Contains(what, StringComparison.Ordinal))
                    {
                        return true;
                    }
                }

                await Task.Delay(50);
            }

            lock (_text)
            {
                throw new Xunit.Sdk.XunitException($"'{what}' did not show. Ended: {(Ended.Task.IsCompleted ? Ended.Task.Result : "no")}. Output: {System.Text.Json.JsonSerializer.Serialize(_text.ToString())}");
            }
        }
    }

    [Fact]
    public async Task Cmd_runs_in_a_terminal_and_reports_its_end()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763))
        {
            return;
        }

        var sink = new Sink();
        using var term = new TerminalSession("t", new ConPty(LocalShells.Get("cmd").CommandLine, Path.GetTempPath(), 80, 25), sink);
        Assert.True(term.IsLocal);
        Assert.Throws<InvalidOperationException>(() => term.Connection);
        term.Write("set /a 6*7+1000\r");
        Assert.True(await sink.Shows("1042"));
        term.Resize(100, 30);
        term.Write("exit\r");
        Assert.Equal("The shell ended.", await sink.Ended.Task.WaitAsync(TimeSpan.FromSeconds(10)));
    }

    [Fact]
    public async Task Closing_a_busy_local_terminal_does_not_hang()
    {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763))
        {
            return;
        }

        var sink = new Sink();
        var term = new TerminalSession("t", new ConPty(LocalShells.Get("cmd").CommandLine, Path.GetTempPath(), 80, 25), sink);
        term.Write("for /l %i in (1,1,1000000) do @echo busy-%i\r");
        Assert.True(await sink.Shows("busy-100"));
        await Task.Run(term.Dispose).WaitAsync(TimeSpan.FromSeconds(5));
        await sink.Ended.Task.WaitAsync(TimeSpan.FromSeconds(5));
    }
}
