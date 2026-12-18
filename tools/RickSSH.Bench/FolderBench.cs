using System.Diagnostics;
using RickSSH.Core.Sftp;
using RickSSH.Core.Ssh;

/// <summary>
/// Uploads folders the way a drop from Explorer does, through the TransferManager, and checks they
/// arrived whole: 2 000 small files in 40 subfolders (a source tree), 4 × 16 MiB, and both together.
/// </summary>
static class FolderBench
{
    public static async Task RunAsync(SshConnection conn, string work, List<(string, string)> results)
    {
        var rnd = new Random(42);
        var small = Path.Combine(work, "small");
        long smallBytes = 0;
        for (var d = 0; d < 40; d++)
        {
            var dir = Path.Combine(small, $"pkg{d}", "src");
            Directory.CreateDirectory(dir);
            for (var f = 0; f < 50; f++)
            {
                var data = new byte[rnd.Next(200, 8000)];
                rnd.NextBytes(data);
                File.WriteAllBytes(Path.Combine(dir, $"file{f}.ts"), data);
                smallBytes += data.Length;
            }
        }

        // Names that must survive the trip, and an empty folder.
        Directory.CreateDirectory(Path.Combine(small, "empty"));
        File.WriteAllText(Path.Combine(small, "pkg0", "café ñ 名前.txt"), "hola");
        smallBytes += 4;

        var big = Path.Combine(work, "big");
        Directory.CreateDirectory(big);
        var blob = new byte[16 << 20];
        rnd.NextBytes(blob);
        for (var i = 0; i < 4; i++)
        {
            File.WriteAllBytes(Path.Combine(big, $"asset{i}.bin"), blob);
        }

        var single = Path.Combine(work, "single.bin");
        var one = new byte[64 << 20];
        rnd.NextBytes(one);
        File.WriteAllBytes(single, one);
        await One(conn, results, "one 64 MiB file", [single], 1, one.Length);
        await One(conn, results, "2 001 small files", [small], 2001, smallBytes);
        await One(conn, results, "4 × 16 MiB", [big], 4, 4L * blob.Length);
        await One(conn, results, "both", [small, big], 2005, smallBytes + 4L * blob.Length);
        await One(conn, results, "2 001 small files, again", [small], 2001, smallBytes);
    }

    /// <summary>Cancel mid-way: it must stop at once and leave no half-written file.</summary>
    public static async Task CancelAsync(SshConnection conn, string work, List<(string, string)> results)
    {
        var dir = Path.Combine(work, "cancel");
        Directory.CreateDirectory(dir);
        var blob = new byte[64 << 20];
        new Random(7).NextBytes(blob);
        for (var i = 0; i < 8; i++)
        {
            File.WriteAllBytes(Path.Combine(dir, $"part{i}.bin"), blob);
        }

        const string remoteDir = "/tmp/rickssh-cancel-bench";
        await conn.RunAsync($"rm -rf {remoteDir}");
        var transfers = new TransferManager();
        var done = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        var id = "";
        var cancelAt = new Stopwatch();
        transfers.Progress += p =>
        {
            if (p.BytesDone > 80L << 20 && !cancelAt.IsRunning)
            {
                cancelAt.Start();
                transfers.Cancel(id);
            }

            if (p.State != "running")
            {
                done.TrySetResult(p);
            }
        };

        id = transfers.Upload(conn, [dir], remoteDir);
        var r = await done.Task;
        var stopMs = cancelAt.Elapsed.TotalMilliseconds;
        await Task.Delay(500);
        var (_, sizes) = await conn.RunAsync($"find {remoteDir} -type f -printf '%s\\n' 2>/dev/null");
        var all = sizes.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var partial = all.Count(s => s.Trim() != blob.Length.ToString());
        results.Add(("Cancel during a 512 MiB folder upload",
            $"{r.State} {stopMs:F0} ms after Cancel; {all.Length - partial} whole files kept, {partial} partial left{(r.State == "cancelled" && partial == 0 ? "" : " FAIL")}"));
        await conn.RunAsync($"rm -rf {remoteDir}");

        // A folder the server refuses: a clear error, no hang.
        done = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        var sw = Stopwatch.StartNew();
        transfers.Upload(conn, [dir], "/proc/rickssh-not-allowed");
        var e = await done.Task;
        results.Add(("Upload into a folder the server refuses", $"{e.State} after {sw.Elapsed.TotalMilliseconds:F0} ms: {e.Error}"));
    }

    private static async Task One(SshConnection conn, List<(string, string)> results, string what, string[] roots, int files, long bytes)
    {
        const string remoteDir = "/tmp/rickssh-folder-bench";
        await conn.RunAsync($"rm -rf {remoteDir} && mkdir -p {remoteDir}");
        var transfers = new TransferManager();
        var done = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        var first = new TaskCompletionSource<double>(TaskCreationOptions.RunContinuationsAsynchronously);
        var sw = Stopwatch.StartNew();
        transfers.Progress += p =>
        {
            if (p.BytesDone > 0)
            {
                first.TrySetResult(sw.Elapsed.TotalMilliseconds);
            }

            if (p.State != "running")
            {
                done.TrySetResult(p);
            }
        };

        transfers.Upload(conn, roots, remoteDir);
        var r = await done.Task;
        var secs = sw.Elapsed.TotalSeconds;
        var (_, check) = await conn.RunAsync($"find {remoteDir} -type f | wc -l; find {remoteDir} -type f -exec cat {{}} + | wc -c; " +
            $"[ ! -d {remoteDir}/small ] || (test -d {remoteDir}/small/empty && test -f '{remoteDir}/small/pkg0/café ñ 名前.txt') && echo names-ok");
        var lines = check.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var ok = lines.Length >= 3 && lines[0].Trim() == files.ToString() && lines[1].Trim() == bytes.ToString() && lines[2].Trim() == "names-ok";
        var firstMs = first.Task.IsCompleted ? first.Task.Result : double.NaN;
        results.Add(($"Folder upload: {what} ({bytes / 1048576.0:F0} MiB)",
            r.State == "done" ? $"{secs:F2} s, {bytes / 1048576.0 / secs:F0} MiB/s, first bytes after {firstMs:F0} ms{(ok ? "" : $" MISMATCH ({string.Join(" ", lines)})")}" : r.Error ?? r.State));
        await conn.RunAsync($"rm -rf {remoteDir}");
    }
}
