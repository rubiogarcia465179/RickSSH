using System.Globalization;

namespace RickSSH.Core.Ssh;

/// <summary>
/// CPU, memory and disk of a Linux server, read from /proc and df over the existing connection
/// (an exec channel of its own, never the user's shell). Nothing is installed or changed on the
/// server. Servers without /proc (Windows, network gear...) give null, and the UI shows nothing.
/// </summary>
public sealed record ServerStats(double? CpuPercent, long MemUsedKb, long MemTotalKb, long DiskUsedKb, long DiskTotalKb, double Load1, int Cores)
{
    /// <summary>
    /// Two CPU samples half a second apart (CPU use is a difference), memory, load and the root
    /// file system. Plain POSIX tools that every Linux has (and any login shell can run).
    /// </summary>
    public const string Command =
        "head -1 /proc/stat; sleep 0.5; cat /proc/stat /proc/meminfo /proc/loadavg; echo __df__; df -Pk / | tail -1";

    public static ServerStats? Parse(string output)
    {
        var lines = output.Replace("\r", "").Split('\n');
        var cpuLines = lines.Where(l => l.StartsWith("cpu ", StringComparison.Ordinal)).ToList();
        if (cpuLines.Count < 1)
        {
            return null; // not Linux
        }

        double? cpu = null;
        if (cpuLines.Count >= 2 && Ticks(cpuLines[0]) is { } a && Ticks(cpuLines[1]) is { } b && b.Total > a.Total)
        {
            cpu = Math.Clamp(100.0 * (1 - (double)(b.Idle - a.Idle) / (b.Total - a.Total)), 0, 100);
        }

        var cores = lines.Count(l => l.Length > 3 && l.StartsWith("cpu", StringComparison.Ordinal) && char.IsDigit(l[3]));
        long Mem(string key) =>
            lines.FirstOrDefault(l => l.StartsWith(key + ":", StringComparison.Ordinal)) is { } l &&
            long.TryParse(l[(key.Length + 1)..].Trim().Split(' ')[0], out var kb) ? kb : 0;
        var total = Mem("MemTotal");
        var available = Mem("MemAvailable");
        if (available == 0)
        {
            available = Mem("MemFree") + Mem("Buffers") + Mem("Cached"); // kernels before 3.14
        }

        // /proc/loadavg: "0.08 0.11 0.08 1/123 4567"
        var load = 0.0;
        var loadLine = lines.FirstOrDefault(l => l.Split(' ') is { Length: 5 } f && f[3].Contains('/'));
        if (loadLine is not null)
        {
            double.TryParse(loadLine.Split(' ')[0], NumberStyles.Float, CultureInfo.InvariantCulture, out load);
        }

        // df -Pk: "/dev/sda1 1024-blocks Used Available Capacity Mounted-on"
        long diskTotal = 0, diskUsed = 0;
        var df = Array.IndexOf(lines, "__df__");
        if (df >= 0 && df + 1 < lines.Length)
        {
            var f = lines[df + 1].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (f.Length >= 6 && long.TryParse(f[2], out var used) && long.TryParse(f[3], out var avail))
            {
                diskUsed = used;
                diskTotal = used + avail; // what you can use: reserved blocks left out, like df's Use%
            }
        }

        return new ServerStats(cpu, Math.Max(0, total - available), total, diskUsed, diskTotal, load, Math.Max(1, cores));
    }

    private static (long Total, long Idle)? Ticks(string line)
    {
        // cpu  user nice system idle iowait irq softirq steal [guest guest_nice]: guest time is already in user.
        var f = line.Split(' ', StringSplitOptions.RemoveEmptyEntries).Skip(1).Take(8).Select(x => long.TryParse(x, out var n) ? n : 0).ToArray();
        if (f.Length < 4)
        {
            return null;
        }

        return (f.Sum(), f[3] + (f.Length > 4 ? f[4] : 0));
    }
}
