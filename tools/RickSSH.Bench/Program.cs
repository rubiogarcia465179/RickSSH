// RickSSH.Bench: measures the engine's real latency and throughput against a server,
// through the same SessionManager/TerminalSession/TransferManager code the app uses.
//
//   dotnet run -c Release --project tools/RickSSH.Bench -- <host> <port> <user> <private-key-file> [MiB]
//
// Uses key auth and an isolated temp profile/known-hosts store (auto-trusts the host key).
using System.Diagnostics;
using System.Text;
using RickSSH.Core;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;
using RickSSH.Core.Sftp;
using RickSSH.Core.Ssh;
using RickSSH.Core.Terminal;

if (args is ["--print-injection"])
{
    // For testing the shell integration line in real shells.
    Console.Write(RickSSH.Core.Terminal.ShellIntegration.BuildInjection(null, null, colorPrompt: true).TrimEnd('\r'));
    return 0;
}

if (args is ["--auth-check", var ah, var ap, var au, var apw, .. var rest])
{
    // Login paths of "Automatic" sessions against a real server (e.g. one that allows only publickey,password).
    return await AuthCheck.RunAsync(ah, int.Parse(ap), au, apw, rest.FirstOrDefault());
}

// --folder: only the folder upload (many small files + a few large), the case of dropping a project folder.
var folderMode = args.Length > 0 && args[0] == "--folder";
// --compare: SFTP vs tar for uploads and downloads of the same data.
var compareMode = args.Length > 0 && args[0] == "--compare";
if (compareMode)
{
    args = args[1..];
}

if (folderMode)
{
    args = args[1..];
}

// --upload <local folder>: upload that folder the way the Files panel does, and report the outcome.
string? uploadPath = null;
if (args.Length > 1 && args[0] == "--upload")
{
    uploadPath = args[1];
    args = args[2..];
}

if (args.Length < 4)
{
    Console.Error.WriteLine("usage: RickSSH.Bench <host> <port> <user> <private-key-file> [MiB=256]");
    return 2;
}

var (host, port, user, keyFile) = (args[0], int.Parse(args[1]), args[2], args[3]);
var mib = args.Length > 4 ? int.Parse(args[4]) : 256;
var work = Path.Combine(Path.GetTempPath(), "rickssh-bench-" + Environment.ProcessId);
Directory.CreateDirectory(work);

var store = ProfileStore.Load(Path.Combine(work, "s.json"));
var vault = new CredentialVault(Path.Combine(work, "v.bin"), new NoProtector());
var known = new KnownHostsStore(Path.Combine(work, "k.json"));
var profile = store.Upsert(new SessionProfile
{
    Name = "bench", Host = host, Port = port, Username = user, Auth = AuthKind.PrivateKey, PrivateKeyPath = keyFile,
    Advanced = { ShellIntegration = ShellIntegrationMode.Off },
});

var sink = new Sink();
using var mgr = new SessionManager(new SshConnector(store, vault, known, new TrustAll()), store, sink);
sink.Acker = (id, n) => mgr.Ack(id, n); // play the role of xterm.js acknowledging rendered output
var results = new List<(string, string)>();

// 1. Connect + first prompt.
var sw = Stopwatch.StartNew();
var t1 = await mgr.OpenTerminalAsync(profile.Id, 200, 50, false, default);
results.Add(("Connect: TCP + key exchange + auth + shell channel", $"{sw.Elapsed.TotalMilliseconds:F0} ms"));
sink.WaitQuiet(t1.Id, 300);
results.Add(("Key exchange / host key / cipher", $"{t1.KeyExchange}{(t1.PostQuantum ? " (post-quantum hybrid)" : "")} / {t1.HostKeyAlgorithm} / {t1.Cipher}"));

if (uploadPath is not null)
{
    var tm = new TransferManager();
    var fin = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
    tm.Progress += p =>
    {
        if (p.State != "running")
        {
            fin.TrySetResult(p);
        }
    };
    var upConn = mgr.Get(t1.Id)!.Connection;
    await upConn.RunAsync("rm -rf /tmp/rickssh-upload-test");
    sw.Restart();
    // RICKSSH_NO_WSL_TAR=1: the Windows way even for WSL folders; RICKSSH_SKIP_HEAVY=1: leave out node_modules & co.
    TransferManager.UseWslTar = Environment.GetEnvironmentVariable("RICKSSH_NO_WSL_TAR") != "1";
    List<string>? leaveOut = null;
    if (Environment.GetEnvironmentVariable("RICKSSH_SKIP_HEAVY") == "1")
    {
        var heavy = await HeavyFolders.FindAsync([uploadPath]);
        Console.WriteLine("heavy: " + string.Join(", ", heavy.Select(h => $"{h.Name} {h.Files} files {h.Bytes} B")) + $" (found in {sw.Elapsed.TotalSeconds:F2} s)");
        leaveOut = heavy.Select(h => h.Path).ToList();
    }

    sw.Restart();
    tm.Upload(upConn, [uploadPath], "/tmp/rickssh-upload-test", null, leaveOut);
    var r = await fin.Task;
    Console.WriteLine($"state={r.State} files={r.FilesDone}/{r.FilesTotal} bytes={r.BytesDone}/{r.BytesTotal} secs={sw.Elapsed.TotalSeconds:F1} error={r.Error}");
    if (Environment.GetEnvironmentVariable("RICKSSH_DOWNLOAD") == "1")
    {
        // Fetch the folder back the normal way (the app picks SFTP or tar) and count what arrived.
        var backDir = Path.Combine(work, "back");
        var fin2 = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
        var tm2 = new TransferManager();
        tm2.Progress += p =>
        {
            if (p.State != "running")
            {
                fin2.TrySetResult(p);
            }
        };
        sw.Restart();
        tm2.Download(upConn, ["/tmp/rickssh-upload-test/" + Path.GetFileName(uploadPath.TrimEnd('\\', '/'))], backDir);
        var d = await fin2.Task;
        var count = Directory.Exists(backDir) ? Directory.EnumerateFiles(backDir, "*", SearchOption.AllDirectories).Count() : 0;
        Console.WriteLine($"download state={d.State} files={d.FilesDone} on disk={count} secs={sw.Elapsed.TotalSeconds:F1} error={d.Error}");
    }

    if (Environment.GetEnvironmentVariable("RICKSSH_KEEP") == "1")
    {
        Directory.Delete(work, true);
        return r.State == "done" ? 0 : 1; // leave the upload there to compare
    }

    // New file: made once, refused the second time.
    await RemoteFs.CreateFileAsync(upConn, "/tmp/rickssh-upload-test/new.txt");
    string again;
    try
    {
        await RemoteFs.CreateFileAsync(upConn, "/tmp/rickssh-upload-test/new.txt");
        again = "created twice (WRONG)";
    }
    catch (IOException ex)
    {
        again = "refused: " + ex.Message;
    }

    Console.WriteLine($"new file: {(await upConn.RunAsync("wc -c < /tmp/rickssh-upload-test/new.txt")).Output.Trim()} bytes; second time {again}");
    // Duplicate (a folder and a file, next to themselves), like Ctrl+D.
    await RemoteFileOps.CopyAsync(upConn, ["/tmp/rickssh-upload-test/proj/src", "/tmp/rickssh-upload-test/new.txt"], "/tmp/rickssh-upload-test/proj", CancellationToken.None);
    await RemoteFileOps.CopyAsync(upConn, ["/tmp/rickssh-upload-test/new.txt"], "/tmp/rickssh-upload-test", CancellationToken.None);
    Console.WriteLine("duplicate: " + (await upConn.RunAsync("cd /tmp/rickssh-upload-test && ls -d proj/src* proj/new* new* | tr '\\n' ' '")).Output.Trim());
    // Then delete it the way the Files panel does.
    sw.Restart();
    await RemoteFs.DeleteAsync(upConn, ["/tmp/rickssh-upload-test"]);
    var left = await upConn.RunAsync("test -e /tmp/rickssh-upload-test && echo still there || echo gone");
    Console.WriteLine($"delete secs={sw.Elapsed.TotalSeconds:F2} {left.Output.Trim()}");
    Directory.Delete(work, true);
    return r.State == "done" ? 0 : 1;
}

if (compareMode)
{
    await CompareBench.RunAsync(mgr.Get(t1.Id)!.Connection, work, results);
    PrintResults();
    Directory.Delete(work, true);
    return 0;
}

if (folderMode)
{
    await FolderBench.RunAsync(mgr.Get(t1.Id)!.Connection, work, results);
    await FolderBench.CancelAsync(mgr.Get(t1.Id)!.Connection, work, results);
    PrintResults();
    Directory.Delete(work, true);
    return 0;
}

// 2. Second tab on the same connection (channel multiplexing).
sw.Restart();
var t2 = await mgr.OpenTerminalAsync(profile.Id, 200, 50, false, default);
var t2open = sw.Elapsed.TotalMilliseconds;
results.Add(("Second tab, same host (new channel)", $"{t2open:F1} ms"));
mgr.CloseTerminal(t2.Id);

// 3. Keystroke echo round trip (what you feel when typing).
var rtts = new List<double>();
for (var i = 0; i < 300; i++)
{
    sink.Expect("x");
    var s = Stopwatch.GetTimestamp();
    mgr.Write(t1.Id, "x");
    if (!sink.Wait(2000))
    {
        throw new TimeoutException("no echo");
    }

    rtts.Add(Stopwatch.GetElapsedTime(s).TotalMilliseconds);
    if (i % 50 == 49)
    {
        mgr.Write(t1.Id, "\u0015"); // Ctrl+U clears the line
        sink.WaitQuiet(t1.Id, 50);
    }
}

mgr.Write(t1.Id, "\u0015");
rtts.Sort();
results.Add(("Keystroke echo RTT p50 / p95 / p99", $"{P(rtts, 50):F2} / {P(rtts, 95):F2} / {P(rtts, 99):F2} ms"));

// 4. Terminal output throughput (server -> decoded text ready for xterm.js).
sink.WaitQuiet(t1.Id, 200);
sink.Expect("__END__");
sw.Restart();
mgr.Write(t1.Id, $"head -c {mib}M /dev/zero | tr '\\0' 'x'; echo; echo __EN\"\"D__\r");
if (!sink.Wait(600_000))
{
    throw new TimeoutException("throughput run did not finish");
}

var secs = sw.Elapsed.TotalSeconds;
results.Add(($"Terminal output ({mib} MiB)", $"{mib / secs:F0} MiB/s ({secs:F2} s)"));

// 5. SFTP upload / download through the transfer manager.
var conn = mgr.Get(t1.Id)!.Connection;
var local = Path.Combine(work, "blob.bin");
await using (var fs = File.Create(local))
{
    var buf = new byte[1 << 20];
    Random.Shared.NextBytes(buf);
    for (var i = 0; i < mib; i++)
    {
        fs.Write(buf);
    }
}

var transfers = new TransferManager();
var done = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
transfers.Progress += p =>
{
    if (p.State != "running")
    {
        done.TrySetResult(p);
    }
};

const string remoteDir = "/tmp";
sw.Restart();
transfers.Upload(conn, [local], remoteDir);
var up = await done.Task;
var upSecs = sw.Elapsed.TotalSeconds;
results.Add(($"SFTP upload ({mib} MiB)", up.State == "done" ? $"{mib / upSecs:F0} MiB/s ({upSecs:F2} s)" : up.Error ?? up.State));

done = new TaskCompletionSource<TransferProgress>(TaskCreationOptions.RunContinuationsAsynchronously);
var back = Path.Combine(work, "back");
sw.Restart();
transfers.Download(conn, [remoteDir + "/blob.bin"], back);
var down = await done.Task;
var downSecs = sw.Elapsed.TotalSeconds;
var ok = down.State == "done" && new FileInfo(Path.Combine(back, "blob.bin")).Length == new FileInfo(local).Length;
results.Add(($"SFTP download ({mib} MiB)", down.State == "done" ? $"{mib / downSecs:F0} MiB/s ({downSecs:F2} s){(ok ? "" : " SIZE MISMATCH")}" : down.Error ?? down.State));
await conn.RunAsync("rm -f /tmp/blob.bin");

PrintResults();
Directory.Delete(work, true);
return 0;

void PrintResults()
{
    Console.WriteLine($"| Measurement ({host}:{port}) | Result |");
    Console.WriteLine("|---|---|");
    foreach (var (k, v) in results)
    {
        Console.WriteLine($"| {k} | {v} |");
    }
}

static double P(List<double> sorted, int pct) => sorted[Math.Min(sorted.Count - 1, (int)Math.Ceiling(pct / 100.0 * sorted.Count) - 1)];

sealed class Sink : ITerminalSink
{
    private readonly object _gate = new();
    private string _tail = "";
    private string? _needle;
    private bool _found;
    private long _lastOutput = Stopwatch.GetTimestamp();

    public Action<string, int>? Acker;

    public void Output(string terminalId, string text)
    {
        lock (_gate)
        {
            // Look for the marker in (previous tail + new text) only: O(chunk), not O(history).
            if (_needle is not null && !_found)
            {
                var window = _tail + (text.Length > 4096 ? text[^4096..] : text);
                _found = window.Contains(_needle, StringComparison.Ordinal);
                _tail = window.Length > 64 ? window[^64..] : window;
                if (_found)
                {
                    Monitor.PulseAll(_gate);
                }
            }

            _lastOutput = Stopwatch.GetTimestamp();
        }

        Acker?.Invoke(terminalId, text.Length);
    }

    public void CwdChanged(string terminalId, string cwd) { }

    public void Closed(string terminalId, string reason) { }

    /// <summary>Arms a wait for <paramref name="needle"/>; call before sending the command.</summary>
    public void Expect(string needle)
    {
        lock (_gate)
        {
            _needle = needle;
            _found = false;
            _tail = "";
        }
    }

    public bool Wait(int timeoutMs)
    {
        var deadline = Environment.TickCount64 + timeoutMs;
        lock (_gate)
        {
            while (!_found)
            {
                var left = deadline - Environment.TickCount64;
                if (left <= 0)
                {
                    return false;
                }

                Monitor.Wait(_gate, (int)left);
            }

            return true;
        }
    }

    public void WaitQuiet(string id, int quietMs)
    {
        while (true)
        {
            long last;
            lock (_gate)
            {
                last = _lastOutput;
            }

            var idle = Stopwatch.GetElapsedTime(last).TotalMilliseconds;
            if (idle >= quietMs)
            {
                return;
            }

            Thread.Sleep(Math.Max(1, quietMs - (int)idle));
        }
    }
}

sealed class TrustAll : IConnectPrompts
{
    /// <summary>RICKSSH_BENCH_TRUST_DELAY_MS simulates a person reading the fingerprint before trusting.</summary>
    public async Task<bool> ConfirmHostKeyAsync(HostKeyInfo key, HostKeyStatus status, string? previousSha256)
    {
        if (int.TryParse(Environment.GetEnvironmentVariable("RICKSSH_BENCH_TRUST_DELAY_MS"), out var ms))
        {
            Console.WriteLine($"(host key {key.Algorithm} SHA256:{key.Sha256} - trusting after {ms} ms)");
            await Task.Delay(ms);
        }

        return true;
    }

    public Task<SecretAnswer?> AskSecretAsync(string sessionName, string prompt, bool offerSave) => Task.FromResult<SecretAnswer?>(null);
}

sealed class NoProtector : ISecretProtector
{
    public byte[] Protect(byte[] plain) => plain;

    public byte[] Unprotect(byte[] cipher) => cipher;
}

static class AuthCheck
{
    public static async Task<int> RunAsync(string host, int port, string user, string password, string? refusedKey)
    {
        var dir = Path.Combine(Path.GetTempPath(), "rickssh-authcheck-" + Environment.ProcessId);
        Directory.CreateDirectory(dir);
        var store = ProfileStore.Load(Path.Combine(dir, "s.json"));
        var vault = new CredentialVault(Path.Combine(dir, "v.bin"), new NoProtector());
        var known = new KnownHostsStore(Path.Combine(dir, "k.json"));
        var fails = 0;

        async Task Case(string name, SessionProfile p, string? savedPassword, int expectedPrompts)
        {
            p = store.Upsert(p);
            if (savedPassword is not null)
            {
                vault.Set(SecretKeys.Password(p.Id), savedPassword);
            }

            var prompts = new AnswerWith(password);
            try
            {
                using var conn = await new SshConnector(store, vault, known, prompts).ConnectAsync(p, default);
                var okCount = prompts.Asked.Count == expectedPrompts;
                fails += okCount ? 0 : 1;
                Console.WriteLine($"{(okCount ? "PASS" : "FAIL")} {name}: connected, prompts: [{string.Join(" | ", prompts.Asked)}]");
            }
            catch (Exception e)
            {
                fails++;
                Console.WriteLine($"FAIL {name}: {e.GetType().Name}: {e.Message} (prompts: [{string.Join(" | ", prompts.Asked)}])");
            }
        }

        SessionProfile Auto(string? key = null) => new() { Name = "auth", Host = host, Port = port, Username = user, Auth = AuthKind.Auto, PrivateKeyPath = key };
        await Case("Automatic, no key, nothing saved -> asks the password once", Auto(), null, 1);
        await Case("Automatic, no key, password saved -> no prompt", Auto(), password, 0);
        if (refusedKey is not null)
        {
            await Case("Automatic, key refused, nothing saved -> asks the password, retries", Auto(refusedKey), null, 1);
            await Case("Automatic, key refused, password saved -> no prompt", Auto(refusedKey), password, 0);
        }

        await Case("Password method, nothing saved -> asks once", new SessionProfile { Name = "pw", Host = host, Port = port, Username = user, Auth = AuthKind.Password }, null, 1);
        Directory.Delete(dir, true);
        return fails == 0 ? 0 : 1;
    }

    private sealed class AnswerWith(string password) : IConnectPrompts
    {
        public List<string> Asked { get; } = new();

        public Task<bool> ConfirmHostKeyAsync(HostKeyInfo key, HostKeyStatus status, string? previousSha256) => Task.FromResult(true);

        public Task<SecretAnswer?> AskSecretAsync(string sessionName, string prompt, bool offerSave)
        {
            Asked.Add(prompt);
            return Task.FromResult<SecretAnswer?>(new SecretAnswer(password, false));
        }
    }
}
