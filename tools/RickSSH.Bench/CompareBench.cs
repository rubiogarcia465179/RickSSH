using System.Diagnostics;
using RickSSH.Core.Sftp;
using RickSSH.Core.Ssh;

/// <summary>
/// --compare: the same data sent and fetched both ways (SFTP vs one tar stream), so the faster
/// method is chosen by measurement. Each case runs twice; the better time counts.
/// </summary>
static class CompareBench
{
    public static async Task RunAsync(SshConnection conn, string work, List<(string, string)> results)
    {
        var rnd = new Random(42);
        var small = Path.Combine(work, "small");
        for (var d = 0; d < 40; d++)
        {
            var dir = Path.Combine(small, $"pkg{d}");
            Directory.CreateDirectory(dir);
            for (var f = 0; f < 50; f++)
            {
                var data = new byte[rnd.Next(200, 8000)];
                rnd.NextBytes(data);
                File.WriteAllBytes(Path.Combine(dir, $"f{f}.ts"), data);
            }
        }

        var medium = Path.Combine(work, "medium");
        Directory.CreateDirectory(medium);
        var blob = new byte[16 << 20];
        rnd.NextBytes(blob);
        for (var i = 0; i < 4; i++)
        {
            File.WriteAllBytes(Path.Combine(medium, $"asset{i}.bin"), blob);
        }

        var single = Path.Combine(work, "single.bin");
        var one = new byte[64 << 20];
        rnd.NextBytes(one);
        File.WriteAllBytes(single, one);

        foreach (var (what, path) in new[] { ("2 000 small files", small), ("4 × 16 MiB", medium), ("one 64 MiB file", single) })
        {
            TransferManager.UploadTarLimit = TransferManager.BigFile;
            var mixed = await Best(() => Up(conn, path));
            TransferManager.UploadTarLimit = long.MaxValue;
            var tar = await Best(() => Up(conn, path));
            TransferManager.UploadTarLimit = TransferManager.BigFile;
            results.Add(($"Upload {what}: big files by SFTP / everything by tar", $"{mixed} / {tar}"));

            await Up(conn, path); // the copy the downloads fetch
            var remote = "/tmp/rickssh-compare/" + Path.GetFileName(path);
            TransferManager.DownloadVia = "sftp";
            var sftp = await Best(() => Down(conn, remote, work));
            TransferManager.DownloadVia = "tar";
            var tarDown = await Best(() => Down(conn, remote, work));
            TransferManager.DownloadVia = null;
            results.Add(($"Download {what}: SFTP / tar", $"{sftp} / {tarDown}"));
        }

        await conn.RunAsync("rm -rf /tmp/rickssh-compare");
    }

    private static async Task<string> Best(Func<Task<double>> run)
    {
        var a = await run();
        var b = await run();
        return $"{Math.Min(a, b):F2} s";
    }

    private static async Task<double> Up(SshConnection conn, string path)
    {
        await conn.RunAsync("rm -rf /tmp/rickssh-compare && mkdir -p /tmp/rickssh-compare");
        return await Timed(t => t.Upload(conn, [path], "/tmp/rickssh-compare"));
    }

    private static async Task<double> Down(SshConnection conn, string remote, string work)
    {
        var local = Path.Combine(work, "down");
        if (Directory.Exists(local))
        {
            Directory.Delete(local, true);
        }

        return await Timed(t => t.Download(conn, [remote], local));
    }

    private static async Task<double> Timed(Action<TransferManager> start)
    {
        var t = new TransferManager();
        var done = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        t.Progress += p =>
        {
            if (p.State != "running")
            {
                done.TrySetResult(p);
            }
        };
        var sw = Stopwatch.StartNew();
        start(t);
        var r = await done.Task;
        if (r.State != "done" || r.Error is not null)
        {
            throw new InvalidOperationException($"{r.State}: {r.Error}");
        }

        return sw.Elapsed.TotalSeconds;
    }
}
