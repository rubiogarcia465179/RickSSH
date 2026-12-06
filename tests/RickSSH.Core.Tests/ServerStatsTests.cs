using RickSSH.Core.Ssh;

namespace RickSSH.Core.Tests;

public class ServerStatsTests
{
    private const string Linux =
        "cpu  100 0 100 800 0 0 0 0 0 0\n" +
        "cpu  150 0 150 900 0 0 0 0 0 0\n" +
        "cpu0 75 0 75 450 0 0 0 0 0 0\ncpu1 75 0 75 450 0 0 0 0 0 0\nintr 123\n" +
        "MemTotal:        8000000 kB\nMemFree:          500000 kB\nMemAvailable:    6000000 kB\n" +
        "0.42 0.30 0.20 1/123 4567\n" +
        "__df__\n/dev/sda1  100000000  60000000  40000000  60% /\n";

    [Fact]
    public void Reads_cpu_memory_load_and_disk()
    {
        var s = ServerStats.Parse(Linux)!;
        Assert.Equal(50, s.CpuPercent!.Value, 1);   // 100 busy of 200 ticks between the samples
        Assert.Equal(2_000_000, s.MemUsedKb);       // total - available
        Assert.Equal(8_000_000, s.MemTotalKb);
        Assert.Equal(0.42, s.Load1, 2);
        Assert.Equal(2, s.Cores);
        Assert.Equal(60_000_000, s.DiskUsedKb);
        Assert.Equal(100_000_000, s.DiskTotalKb);
    }

    [Fact]
    public void Servers_without_proc_give_nothing() =>
        Assert.Null(ServerStats.Parse("'head' is not recognized as an internal or external command\r\n"));

    [Fact]
    public void Old_kernels_without_MemAvailable_still_work()
    {
        var s = ServerStats.Parse("cpu  1 0 1 8\nMemTotal: 1000 kB\nMemFree: 200 kB\nBuffers: 100 kB\nCached: 300 kB\n")!;
        Assert.Null(s.CpuPercent); // one sample only
        Assert.Equal(400, s.MemUsedKb);
    }
}
