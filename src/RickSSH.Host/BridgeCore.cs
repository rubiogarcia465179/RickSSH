using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Serialization;
using RickSSH.Core;
using RickSSH.Core.Import;
using RickSSH.Core.Local;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;
using RickSSH.Core.Sftp;
using RickSSH.Core.Ssh;
using RickSSH.Core.Sync;
using RickSSH.Core.Terminal;

namespace RickSSH.Host;

/// <summary>The persistent stores, loaded once at startup.</summary>
public sealed record AppServices(ProfileStore Profiles, CredentialVault Vault, KnownHostsStore KnownHosts)
{
    public static AppServices Load(AppPaths paths, ISecretProtector protector) =>
        new(ProfileStore.Load(paths.Sessions), new CredentialVault(paths.Vault, protector), new KnownHostsStore(paths.KnownHosts));
}

/// <summary>
/// The only connection between the web UI and the SSH engine.
/// <para>Hot path (strings, no JSON): <c>\u0001i</c> input, <c>\u0001m</c> multi-exec input,
/// <c>\u0001a</c> render acks, <c>\u0001r</c> resizes, and <c>\u0001o</c> output.</para>
/// <para>Everything else is JSON: <c>rpc</c> calls with a result, <c>ask</c>/<c>answer</c> for
/// host-key and password prompts, and pushed events.</para>
/// </summary>
public sealed class BridgeCore : ITerminalSink, IConnectPrompts, IDisposable
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly IHostPlatform _ui;
    private readonly AppPaths _paths;
    private readonly AppServices _s;
    private readonly SessionManager _sessions;
    private readonly TransferManager _transfers = new();
    private readonly OutputHub _output;
    private readonly RemoteEditor _editor;
    private readonly SessionSync _sync;
    private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> _asks = new();
    private readonly ConcurrentDictionary<string, BlobUpload> _blobs = new();
    private int _askSeq;

    public BridgeCore(IHostPlatform platform, AppPaths paths, AppServices services)
    {
        _ui = platform;
        _paths = paths;
        _s = services;
        _output = new OutputHub(_ui, frame => _ui.PostString(frame));
        _sessions = new SessionManager(new SshConnector(_s.Profiles, _s.Vault, _s.KnownHosts, this), _s.Profiles, this);
        _sessions.ConnectionLost += (profileId, ex) => PostEvent("connLost", new { profileId, message = ex.Message });
        _transfers.Progress += p => PostEvent("xfer", p);
        _editor = new RemoteEditor(_paths.TempDir, (level, text) => PostEvent("toast", new { level, text }));
        _s.Profiles.Changed += () => PostEvent("profiles", new { doc = _s.Profiles.Snapshot() });
        _sync = new SessionSync(paths.Sync, _s.Profiles, _s.Vault);
        _sync.Failed += message => PostEvent("toast", new { level = "error", text = "Sync: " + message });
        _sync.Start();
        System.Net.NetworkInformation.NetworkChange.NetworkAddressChanged += OnNetworkChanged;
    }

    private void OnNetworkChanged(object? sender, EventArgs e) => PostEvent("net", new { addresses = NetworkInfo.Addresses() });

    /// <summary>Only web links leave the app; anything else (file:, custom schemes) is ignored.</summary>
    public static bool TryWebUri(string url, out Uri uri) =>
        Uri.TryCreate(url, UriKind.Absolute, out uri!) && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp);

    public void OpenExternal(string url)
    {
        if (TryWebUri(url, out var u))
        {
            _ui.OpenExternal(u);
        }
    }

    // ---------------------------------------------------------------- messages from the UI

    /// <summary>
    /// Builds the JSON serializer's metadata for the first answers (sessions, settings) ahead of
    /// time, on a background thread while Edge starts, instead of during the UI's first call.
    /// </summary>
    public static void WarmUp(AppServices services)
    {
        using var doc = JsonDocument.Parse("{\"op\":\"rpc\",\"id\":1,\"method\":\"app.init\",\"params\":{}}");
        _ = doc.RootElement.Clone().GetProperty("params");
        _ = JsonSerializer.Serialize(new { op = "rpcResult", id = 1, ok = true, result = new { os = "", doc = services.Profiles.Snapshot(), settings = (string?)null, version = "" } }, Json);
        _ = JsonSerializer.Serialize(new { op = "rpcResult", id = 2, ok = true, result = (object)new TerminalInfo("", "", "", "", "", "", "", "", "", false, false) }, Json);
    }

    /// <summary>
    /// Entry point for every message from the UI (called on the UI thread).
    /// <paramref name="droppedPaths"/> carries real file paths when the host can provide them
    /// (WebView2 on Windows).
    /// </summary>
    /// <summary>
    /// A dropped path that is really there: a file, a folder, or a link, even one whose target is
    /// missing or that Windows can't open (the Linux links of a WSL folder).
    /// </summary>
    internal static bool LocalExists(string? path)
    {
        if (string.IsNullOrEmpty(path))
        {
            return false;
        }

        try
        {
            File.GetAttributes(path);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    public void OnMessage(string msg, IReadOnlyList<string>? droppedPaths = null)
    {
        try
        {
            HandleMessage(msg, droppedPaths);
        }
        catch (Exception ex)
        {
            // A notice, not a message box: that would hold up every terminal until someone clicks it.
            PostEvent("toast", new { level = "error", text = Friendly(ex) });
        }
    }

    private void HandleMessage(string msg, IReadOnlyList<string>? droppedPaths)
    {
        if (msg.Length > 2 && msg[0] == '\u0001')
        {
            HandleFast(msg);
            return;
        }

        using var doc = JsonDocument.Parse(msg);
        var root = doc.RootElement.Clone();
        switch (root.GetProperty("op").GetString())
        {
            case "rpc":
                _ = HandleRpcAsync(root);
                break;
            case "answer":
                if (_asks.TryRemove(root.GetProperty("id").GetInt32(), out var tcs))
                {
                    tcs.TrySetResult(root.GetProperty("value").Clone());
                }

                break;
            case "drop":
                // Windows/WebView2: real paths came with the message. Virtual files (a photo dragged
                // from a browser, WhatsApp, Outlook or the Photos app) have none: ask the UI for their bytes.
                var expected = root.TryGetProperty("count", out var cnt) && cnt.TryGetInt32(out var c) ? c : droppedPaths?.Count ?? 0;
                var real = droppedPaths?.Where(LocalExists).ToList() ?? [];
                if (expected > 0 && real.Count < expected && OptStr(root, "token") is { } token)
                {
                    PostEvent("dropBytes", new { token });
                }
                else if (real.Count > 0)
                {
                    _ = SafeUploadAsync(Str(root, "term"), real, OptStr(root, "dir"), OptStr(root, "fallbackDir"), announce: Flag(root, "announce"));
                }

                break;
            case "dropPaths":
                // Linux: the file manager gave file:// URIs, so we still have real paths.
                _ = SafeUploadAsync(Str(root, "term"), StrList(root, "paths").Where(LocalExists).ToList(), OptStr(root, "dir"), OptStr(root, "fallbackDir"), announce: Flag(root, "announce"));
                break;
            case "blob":
                // macOS (and any web view without paths): the UI streams the dropped files' bytes.
                ReceiveBlobChunk(root);
                break;
            case "blobEnd":
                FinishBlob(root);
                break;
        }
    }

    private void HandleFast(string m)
    {
        var sep = m.IndexOf('\u0001', 2);
        if (sep < 0)
        {
            return;
        }

        var id = m[2..sep];
        switch (m[1])
        {
            case 'i':
                _sessions.Write(id, m[(sep + 1)..]);
                break;
            case 'm':
                _sessions.WriteMany(id.Split(','), m[(sep + 1)..]);
                break;
            case 'a':
                if (int.TryParse(m.AsSpan(sep + 1), out var n))
                {
                    _sessions.Ack(id, n);
                }

                break;
            case 'r':
                var size = m[(sep + 1)..].Split(',');
                if (size.Length == 2 && int.TryParse(size[0], out var cols) && int.TryParse(size[1], out var rows))
                {
                    _sessions.Resize(id, cols, rows);
                }

                break;
        }
    }

    private async Task HandleRpcAsync(JsonElement root)
    {
        var id = root.GetProperty("id").GetInt32();
        var method = root.GetProperty("method").GetString()!;
        var p = root.TryGetProperty("params", out var pp) ? pp : default;
        try
        {
            var result = await DispatchAsync(method, p);
            PostJson(new { op = "rpcResult", id, ok = true, result });
        }
        catch (Exception ex)
        {
            PostJson(new { op = "rpcResult", id, ok = false, error = Friendly(ex) });
        }
    }

    // Runs on the UI thread; awaits resume on it, so WPF dialogs and the clipboard are safe here.
    private async Task<object?> DispatchAsync(string method, JsonElement p)
    {
        switch (method)
        {
            case "app.init":
                return new
                {
                    os = _ui.OsName,
                    doc = _s.Profiles.Snapshot(),
                    settings = File.Exists(_paths.Settings) ? await File.ReadAllTextAsync(_paths.Settings) : null,
                        version = typeof(BridgeCore).Assembly.GetName().Version?.ToString(3),
                };
            case "net.addresses":
                return NetworkInfo.Addresses();
            case "net.publicIp":
                return await NetworkInfo.PublicIpAsync();
            case "app.openExternal":
                OpenExternal(Str(p, "url"));
                return null;
            case "settings.save":
                await File.WriteAllTextAsync(_paths.Settings, Str(p, "json"));
                return null;

            // -------- sessions and folders
            case "profiles.quick":
            {
                // Quick connect: "user@host[:port]" as you would type it after ssh, no saved session needed.
                var t = QuickTarget.Parse(Str(p, "target")) ?? throw new ArgumentException("Type user@host, user@host:port or an ssh command.");
                var user = t.User ?? Environment.UserName; // like ssh: your own user name by default
                var name = $"{user}@{t.Host}{(t.Port == 22 ? "" : ":" + t.Port)}";
                return _s.Profiles.AddTransient(new SessionProfile { Name = name, Host = t.Host, Port = t.Port, Username = user });
            }

            case "profiles.save":
                return SaveProfile(p);
            case "profiles.delete":
                _s.Profiles.DeleteSession(Str(p, "id"));
                _s.Vault.DeleteAllFor(Str(p, "id"));
                return null;
            case "profiles.duplicate":
                var copy = _s.Profiles.Duplicate(Str(p, "id"));
                _s.Vault.CopyAll(Str(p, "id"), copy.Id);
                return copy;
            case "profiles.rename":
                _s.Profiles.RenameSession(Str(p, "id"), Str(p, "name"));
                return null;
            case "profiles.move":
                _s.Profiles.MoveSession(Str(p, "id"), OptStr(p, "folderId"));
                return null;
            case "folders.add":
                return _s.Profiles.AddFolder(Str(p, "name"), OptStr(p, "parentId"), OptStr(p, "spaceId"));
            case "spaces.add":
                return _s.Profiles.AddSpace(Str(p, "name"));
            case "spaces.rename":
                _s.Profiles.RenameSpace(Str(p, "id"), Str(p, "name"));
                return null;
            case "spaces.delete":
                _s.Profiles.DeleteSpace(Str(p, "id"));
                return null;
            case "spaces.move":
                _s.Profiles.MoveSpace(Str(p, "id"), p.GetProperty("index").GetInt32());
                return null;
            case "spaces.assign":
                foreach (var item in p.GetProperty("items").EnumerateArray())
                {
                    if (Str(item, "type") == "folder")
                    {
                        _s.Profiles.AssignFolderToSpace(Str(item, "id"), OptStr(p, "spaceId"));
                    }
                    else
                    {
                        _s.Profiles.AssignSessionToSpace(Str(item, "id"), OptStr(p, "spaceId"));
                    }
                }

                return null;
            case "folders.rename":
                _s.Profiles.RenameFolder(Str(p, "id"), Str(p, "name"));
                return null;
            case "folders.move":
                _s.Profiles.MoveFolder(Str(p, "id"), OptStr(p, "parentId"));
                return null;
            case "profiles.arrange":
                _s.Profiles.Arrange(OptStr(p, "parentId"), OptStr(p, "spaceId"), StrList(p, "keys"));
                return null;
            case "profiles.sortAlpha":
                _s.Profiles.SortAlphabetically();
                return null;
            case "app.titleBar":
                _ui.SetDarkTitleBar(p.GetProperty("dark").GetBoolean());
                return null;
            case "app.notify":
                _ui.Notify(Str(p, "title"), Str(p, "text"));
                return null;
            case "app.activate":
                _ui.Activate();
                return null;
            case "folders.expand":
                _s.Profiles.SetFolderExpanded(Str(p, "id"), p.GetProperty("expanded").GetBoolean());
                return null;
            case "folders.delete":
                foreach (var sid in _s.Profiles.DeleteFolder(Str(p, "id")))
                {
                    _s.Vault.DeleteAllFor(sid);
                }

                return null;
            case "profiles.importMobaXterm":
            {
                // -1: MobaXterm's settings weren't found. Otherwise, how many sessions were added.
                var ini = MobaXtermImporter.FindSettingsFile();
                if (ini is null)
                {
                    return -1;
                }

                var found = MobaXtermImporter.Parse(await File.ReadAllTextAsync(ini));
                return _s.Profiles.ImportTree(found.Sessions.Select(e => (e.Session, e.Folder)));
            }
            case "profiles.importSshConfig":
                var cfg = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".ssh", "config");
                return File.Exists(cfg) ? _s.Profiles.AddMany(SshConfigImporter.Parse(await File.ReadAllTextAsync(cfg)), "Imported (ssh config)") : 0;
            case "profiles.export":
            {
                var target = await _ui.SaveFileAsync("Export sessions", "rickssh-sessions.rickssh", ExportFilter);
                if (target is null)
                {
                    return null;
                }

                await File.WriteAllTextAsync(target, ProfileExporter.Export(_s.Profiles, _s.Vault, Str(p, "passphrase"), p.GetProperty("includeSecrets").GetBoolean()));
                return target;
            }

            case "profiles.import":
            {
                var source = (await _ui.OpenFilesAsync("Import sessions", false, ExportFilter)).FirstOrDefault();
                if (source is null)
                {
                    return null;
                }

                var payload = ProfileExporter.Decrypt(await File.ReadAllTextAsync(source), Str(p, "passphrase"));
                return ProfileExporter.Import(payload, _s.Profiles, _s.Vault);
            }
            case "sync.status":
                return _sync.Status;
            case "sync.enable":
                await _sync.EnableAsync(Str(p, "folder"), OptStr(p, "passphrase"), Flag(p, "includeSecrets"));
                return _sync.Status;
            case "sync.disable":
                await _sync.DisableAsync();
                return _sync.Status;
            case "sync.now":
                await _sync.SyncNowAsync();
                return _sync.Status;

            // -------- shells of this computer
            case "local.list":
                return LocalShells.List().Select(s => new { s.Key, s.Name });
            case "local.profile":
            {
                var shell = LocalShells.Get(Str(p, "key"));
                // The same id every time: tabs of one shell count as one session, like a server's.
                return _s.Profiles.AddTransient(new SessionProfile { Id = "local-" + shell.Key, Name = shell.Name, Host = "This PC", LocalShell = shell.Key });
            }

            case "knownhosts.forget":
                return _s.KnownHosts.Forget(Str(p, "host"), p.GetProperty("port").GetInt32());

            // -------- keys
            case "keys.generate":
                return KeyTools.GenerateEcdsaP256(OptStr(p, "comment") ?? $"{Environment.UserName}@rickssh");
            case "keys.publicFromText":
                return KeyTools.PublicKeyLine(Str(p, "privateKey"), OptStr(p, "passphrase"), OptStr(p, "comment") ?? "");
            case "keys.agent":
                return (await SshAgent.ListAsync()).Select(k => new { k.Fingerprint, k.Type, k.Comment, k.Hardware, publicKey = k.PublicKeyLine });
            case "keys.install":
                return await InstallPublicKeyAsync(Term(p));

            // -------- terminals
            case "conn.prewarm":
            {
                var id = Str(p, "profileId");
                _ = Task.Run(() => _sessions.Prewarm(id));
                return null;
            }

            case "term.open":
                var profileId = Str(p, "profileId");
                var cols = p.GetProperty("cols").GetInt32();
                var rows = p.GetProperty("rows").GetInt32();
                var fresh = p.TryGetProperty("forceNew", out var fn) && fn.GetBoolean();
                var colorPrompt = !p.TryGetProperty("colorPrompt", out var cp) || cp.GetBoolean();
                // Which terminal of this session it is (1, 2...): a persistent one finds its tmux session again by it.
                var slot = p.TryGetProperty("slot", out var sl) && sl.TryGetInt32(out var slotNumber) ? slotNumber : 1;
                // Off the UI thread: connecting may block on host-key or password prompts the UI answers.
                return await Task.Run(() => _sessions.OpenTerminalAsync(profileId, cols, rows, fresh, CancellationToken.None, colorPrompt, slot));
            case "term.close":
                _output.Forget(Str(p, "id"));
                _sessions.CloseTerminal(Str(p, "id"));
                return null;
            case "term.endPersistent":
            {
                // Ends the tmux session on the server, with what runs in it; the terminal closes by itself.
                var term = Term(p);
                if (term.PersistentName is { } persistent)
                {
                    await term.Connection.RunAsync(TmuxPersistence.KillCommand(persistent));
                }

                return null;
            }

            case "vscode.open":
            {
                var term = Term(p);
                var folder = OptStr(p, "folder") ?? await term.CurrentDirAsync() ?? await RemoteFs.HomeAsync(term.Connection);
                var profile = _s.Profiles.Get(term.Connection.Profile.Id) ?? term.Connection.Profile;
                VsCodeLauncher.Open(profile, folder, _ui.OsName, OptStr(p, "codePath"));
                return new { folder, found = true };
            }

            case "vscode.available":
                return VsCodeLauncher.Find(_ui.OsName) is not null;
            case "server.stats":
            {
                // CPU, memory and disk of the active terminal's server (Linux), on its own exec channel.
                var term = Term(p);
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
                var (_, output) = await term.Connection.RunAsync(ServerStats.Command, cts.Token);
                return ServerStats.Parse(output);
            }

            case "term.cwd":
                return _sessions.Get(Str(p, "id")) is { } asked ? await asked.CurrentDirAsync() : null;

            // -------- an image dragged out of a web page (no file attached)
            case "drop.url":
                return await DropUrlAsync(Str(p, "term"), Str(p, "url"), OptStr(p, "dir"), OptStr(p, "fallbackDir"), Flag(p, "announce"));

            // -------- clipboard
            case "clip.paste":
                return await PasteAsync(Str(p, "term"), OptStr(p, "fallbackDir"));
            case "clip.writeText":
                await _ui.WriteClipboardTextAsync(Str(p, "text"));
                return null;

            // -------- SFTP (a server's files; a local terminal has none)
            case "sftp.list":
            {
                // SFTP, or plain shell commands when the server has SFTP switched off (Junos routers).
                var (path, entries) = await RemoteFs.ListAsync(Term(p).Connection, OptStr(p, "path"), CancellationToken.None);
                return new { path, entries };
            }

            case "sftp.mkdir":
                await RemoteFs.MkdirAsync(Term(p).Connection, Str(p, "path"));
                return null;
            case "sftp.newfile":
                await RemoteFs.CreateFileAsync(Term(p).Connection, Str(p, "path"));
                return null;
            case "sftp.rename":
                await RemoteFs.RenameAsync(Term(p).Connection, Str(p, "from"), Str(p, "to"));
                return null;
            case "sftp.delete":
                await RemoteFs.DeleteAsync(Term(p).Connection, StrList(p, "paths"));
                return null;

            case "file.edit":
            {
                // Edit on this PC (VS Code, with your extensions); every save goes back to the server.
                var term = Term(p);
                var local = await _editor.OpenAsync(term.Connection, Str(p, "path"));
                var vsCode = VsCodeLauncher.OpenLocalFile(local, _ui.OsName, OptStr(p, "codePath"));
                return new { local, vsCode };
            }

            case "sftp.upload":
                return await UploadAsync(Str(p, "term"), StrList(p, "paths"), OptStr(p, "dir"), null);
            case "sftp.download":
            {
                var dir = OptStr(p, "dir") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
                return _transfers.Download(Term(p).Connection, StrList(p, "paths"), dir);
            }

            case "sftp.paste":
                return await PasteFilesAsync(Str(p, "from"), Str(p, "to"), StrList(p, "paths"), Str(p, "dir"), p.TryGetProperty("move", out var mv) && mv.GetBoolean());

            case "sftp.copyToClipboard":
            {
                // Remote -> Windows clipboard: download to a temp folder, then put the files on the clipboard.
                var paths = StrList(p, "paths");
                var dir = Path.Combine(_paths.TempDir, "clip-" + DateTime.Now.ToString("yyyyMMdd-HHmmss-fff"));
                var top = paths.Select(r => Path.Combine(dir, RemotePath.Name(r))).ToList();
                return _transfers.Download(Term(p).Connection, paths, dir, doneId =>
                {
                    _ = Task.Run(async () =>
                    {
                        await _ui.WriteClipboardFilesAsync(top);
                        PostEvent("toast", new { level = "info", text = $"Copied {top.Count} item(s) to the clipboard: paste them in your file manager." });
                    });
                });
            }

            case "xfer.cancel":
                _transfers.Cancel(Str(p, "id"));
                return null;

            // -------- tunnels
            case "tunnels.list":
                return Term(p).Connection.Tunnels.List();
            case "tunnels.start":
                return Term(p).Connection.Tunnels.Start(p.GetProperty("spec").Deserialize<TunnelSpec>(Json)!);
            case "tunnels.stop":
                return Term(p).Connection.Tunnels.Stop(Str(p, "id"));

            // -------- native dialogs (they return real paths, which the browser never sees)
            case "dialog.openFiles":
                return await _ui.OpenFilesAsync(OptStr(p, "title") ?? "Choose files", p.ValueKind == JsonValueKind.Object && p.TryGetProperty("multi", out var m) && m.GetBoolean());
            case "dialog.openFolder":
                return await _ui.OpenFolderAsync(OptStr(p, "title") ?? "Choose a folder");

            case "file.readText":
                return await File.ReadAllTextAsync(Str(p, "path"));

            default:
                throw new InvalidOperationException("Unknown method " + method);
        }
    }

    // ---------------------------------------------------------------- operations

    private SessionProfile SaveProfile(JsonElement p)
    {
        var profile = p.GetProperty("profile").Deserialize<SessionProfile>(Json)!;
        if (p.TryGetProperty("secrets", out var secrets) && secrets.ValueKind == JsonValueKind.Object)
        {
            // Absent = keep, null/"" = delete, string = set.
            void Apply(string name, string key)
            {
                if (secrets.TryGetProperty(name, out var v))
                {
                    _s.Vault.Set(key, v.ValueKind == JsonValueKind.String ? v.GetString() : null);
                }
            }

            Apply("password", SecretKeys.Password(profile.Id));

            // Typed-in bridges: { hopId: password | null }.
            if (secrets.TryGetProperty("bridges", out var hops) && hops.ValueKind == JsonValueKind.Object)
            {
                foreach (var hop in hops.EnumerateObject())
                {
                    _s.Vault.Set(SecretKeys.Password(BridgeHop.SecretId(profile.Id, hop.Name)), hop.Value.ValueKind == JsonValueKind.String ? hop.Value.GetString() : null);
                }
            }
            Apply("passphrase", SecretKeys.Passphrase(profile.Id));
            Apply("privateKey", SecretKeys.PrivateKey(profile.Id));
        }

        // A bridge that was removed, or became a saved session, leaves no password behind.
        foreach (var old in _s.Profiles.Get(profile.Id)?.Bridges ?? [])
        {
            if (!profile.Bridges.Any(b => b.Id == old.Id && b.SessionId is null))
            {
                _s.Vault.DeleteAllFor(BridgeHop.SecretId(profile.Id, old.Id));
            }
        }

        foreach (var b in profile.Bridges)
        {
            b.HasSavedPassword = b.SessionId is null && _s.Vault.Has(SecretKeys.Password(BridgeHop.SecretId(profile.Id, b.Id)));
        }

        profile.HasSavedPassword = _s.Vault.Has(SecretKeys.Password(profile.Id));
        profile.HasSavedPassphrase = _s.Vault.Has(SecretKeys.Passphrase(profile.Id));
        profile.HasVaultKey = _s.Vault.Has(SecretKeys.PrivateKey(profile.Id));
        profile.PublicKey = TryPublicKey(profile) ?? profile.PublicKey;
        return _s.Profiles.Upsert(profile);
    }

    private string? TryPublicKey(SessionProfile profile)
    {
        if (profile.Auth == AuthKind.Agent)
        {
            return null; // the editor filled it in from the agent
        }

        try
        {
            var text = _s.Vault.Get(SecretKeys.PrivateKey(profile.Id))
                       ?? (profile.PrivateKeyPath is { } path && File.Exists(path) ? File.ReadAllText(path) : null);
            return text is null ? null : KeyTools.PublicKeyLine(text, _s.Vault.Get(SecretKeys.Passphrase(profile.Id)), $"{Environment.UserName}@rickssh");
        }
        catch (Exception)
        {
            return null; // encrypted key without passphrase etc.; the editor shows no public key
        }
    }

    private async Task<object> InstallPublicKeyAsync(TerminalSession term)
    {
        var profile = _s.Profiles.Get(term.Connection.Profile.Id);
        var key = profile is null ? null : TryPublicKey(profile) ?? profile.PublicKey;
        if (string.IsNullOrWhiteSpace(key))
        {
            throw new InvalidOperationException("This session has no key configured. Add or generate one in the session editor first.");
        }

        var cmd = term.Connection.ServerVersion.Contains("Windows", StringComparison.OrdinalIgnoreCase)
            ? WindowsInstallKeyCommand(key.Trim())
            : PosixInstallKeyCommand(key.Trim());
        var (exit, output) = await term.Connection.RunAsync(cmd);
        return new { ok = exit == 0, output };
    }

    internal static string PosixInstallKeyCommand(string key)
    {
        var q = RemotePath.ShellQuote(key);
        return $"umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && (grep -qxF {q} ~/.ssh/authorized_keys || echo {q} >> ~/.ssh/authorized_keys)";
    }

    /// <summary>
    /// Windows OpenSSH: the key goes into %USERPROFILE%\.ssh\authorized_keys, and for members of
    /// Administrators into C:\ProgramData\ssh\administrators_authorized_keys (the only file
    /// Windows OpenSSH reads for them), with the strict permissions sshd requires.
    /// </summary>
    internal static string WindowsInstallKeyCommand(string key)
    {
        var k = key.Replace("'", "''");
        var script =
            $"$k='{k}';" +
            "function Add-Key($f){ if(-not (Test-Path $f) -or -not (Select-String -Path $f -SimpleMatch $k -Quiet)){ Add-Content -Path $f -Value $k -Encoding ascii } };" +
            "$d=Join-Path $env:USERPROFILE '.ssh'; New-Item -ItemType Directory -Force -Path $d | Out-Null; Add-Key (Join-Path $d 'authorized_keys');" +
            "$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);" +
            "if($admin){ $a=Join-Path $env:ProgramData 'ssh\\administrators_authorized_keys'; Add-Key $a; icacls $a /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' | Out-Null }";
        // -EncodedCommand avoids every cmd.exe / PowerShell quoting pitfall.
        var encoded = Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(script));
        return $"powershell -NoProfile -NonInteractive -EncodedCommand {encoded}";
    }

    /// <summary>Uploads to: an explicit folder, else the shell's current folder, else the SFTP panel's, else home.</summary>
    /// <summary>Asked about when an upload holds more than this in node_modules, .git and the like.</summary>
    private const int HeavyFiles = 300;
    private const long HeavyBytes = 20L << 20;

    /// <param name="announce">Dropped or pasted on a terminal: tell the UI where the files are on the server once they are complete ("dropped").</param>
    /// <returns>The transfer id; empty when the user cancelled at the node_modules question.</returns>
    private async Task<string> UploadAsync(string termId, IReadOnlyList<string> paths, string? dir, string? fallbackDir, bool askHeavy = true, bool announce = false)
    {
        var term = Term(termId);
        if (term.IsLocal)
        {
            // Nothing to copy: the shell can open the files where they are.
            PostEvent("dropped", new { term = termId, paths, local = true });
            return "";
        }

        dir ??= await term.CurrentDirAsync() ?? fallbackDir ?? await RemoteFs.HomeAsync(term.Connection);
        List<string>? exclude = null;
        if (askHeavy)
        {
            // node_modules & co. are usually rebuilt on the server: offer to leave them out.
            var heavy = await HeavyFolders.FindAsync(paths);
            if (heavy.Sum(h => h.Files) >= HeavyFiles || heavy.Sum(h => h.Bytes) >= HeavyBytes)
            {
                var answer = await AskAsync("heavyUpload", new { folders = heavy.Select(h => new { name = h.Name, files = h.Files, bytes = h.Bytes, partial = h.Partial }) });
                var choice = answer.ValueKind == JsonValueKind.String ? answer.GetString() : null;
                if (choice == "skip")
                {
                    exclude = heavy.Select(h => h.Path).ToList();
                }
                else if (choice != "all")
                {
                    return "";
                }
            }
        }

        // Progress shows in the status bar and the file panel; a toast comes when it is done.
        Action<string>? onDone = null;
        if (announce)
        {
            var remote = paths.Where(File.Exists).Select(p => RemotePath.Combine(dir, Path.GetFileName(p))).ToList();
            onDone = _ => PostEvent("dropped", new { term = termId, paths = remote });
        }

        return _transfers.Upload(term.Connection, paths, dir, onDone, exclude);
    }

    private async Task SafeUploadAsync(string termId, IReadOnlyList<string> paths, string? dir, string? fallbackDir, bool askHeavy = true, bool announce = false)
    {
        try
        {
            if (paths.Count > 0)
            {
                await UploadAsync(termId, paths, dir, fallbackDir, askHeavy, announce);
            }
        }
        catch (Exception ex)
        {
            PostEvent("toast", new { level = "error", text = Friendly(ex) });
        }
    }

    private static readonly FileFilter ExportFilter = new("RickSSH export", ["rickssh"]);

    private sealed class BlobUpload
    {
        public required string Root;
        public readonly object Gate = new();
        public readonly Dictionary<string, FileStream> Open = new();
    }

    /// <summary>One chunk of a dropped file streamed by the UI: {id, path (relative), data (base64), last}.</summary>
    private void ReceiveBlobChunk(JsonElement m)
    {
        var id = Str(m, "id");
        var upload = _blobs.GetOrAdd(id, _ => new BlobUpload { Root = Path.Combine(_paths.TempDir, "drop-" + id) });
        var rel = Str(m, "path").Replace('\\', '/');
        if (rel.Split('/').Any(seg => seg is "" or "." or ".."))
        {
            return; // never write outside the drop folder
        }

        var data = Convert.FromBase64String(Str(m, "data"));
        lock (upload.Gate)
        {
            if (!upload.Open.TryGetValue(rel, out var fs))
            {
                var full = Path.Combine(upload.Root, rel);
                Directory.CreateDirectory(Path.GetDirectoryName(full)!);
                upload.Open[rel] = fs = new FileStream(full, FileMode.Create, FileAccess.Write, FileShare.None, 1 << 20);
            }

            fs.Write(data);
            if (m.TryGetProperty("last", out var last) && last.GetBoolean())
            {
                fs.Dispose();
                upload.Open.Remove(rel);
            }
        }
    }

    private void FinishBlob(JsonElement m)
    {
        if (!_blobs.TryRemove(Str(m, "id"), out var upload))
        {
            return;
        }

        lock (upload.Gate)
        {
            foreach (var fs in upload.Open.Values)
            {
                fs.Dispose();
            }
        }

        var roots = StrList(m, "roots").Select(r => Path.Combine(upload.Root, r)).Where(p => File.Exists(p) || Directory.Exists(p)).ToList();
        _ = SafeUploadAsync(Str(m, "term"), roots, OptStr(m, "dir"), OptStr(m, "fallbackDir"), announce: Flag(m, "announce"));
    }

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(60) };
    private const long MaxDroppedImage = 256L << 20;

    /// <summary>Downloads an image dragged from a web page and uploads it like a dropped file.</summary>
    private async Task<object?> DropUrlAsync(string termId, string url, string? dir, string? fallbackDir, bool announce)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp))
        {
            throw new InvalidOperationException("Only images from http(s) addresses can be dropped.");
        }

        using var response = await Http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead);
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength > MaxDroppedImage)
        {
            throw new InvalidOperationException("The dropped image is larger than 256 MB.");
        }

        var name = DroppedFileName(uri, response.Content.Headers.ContentDisposition?.FileNameStar ?? response.Content.Headers.ContentDisposition?.FileName,
            response.Content.Headers.ContentType?.MediaType);
        var folder = Path.Combine(_paths.TempDir, "drop-" + Guid.NewGuid().ToString("N")[..12]);
        Directory.CreateDirectory(folder);
        var path = Path.Combine(folder, name);
        await using (var src = await response.Content.ReadAsStreamAsync())
        await using (var dst = File.Create(path))
        {
            var buffer = new byte[81920];
            long total = 0;
            int n;
            while ((n = await src.ReadAsync(buffer)) > 0)
            {
                total += n;
                if (total > MaxDroppedImage)
                {
                    throw new InvalidOperationException("The dropped image is larger than 256 MB.");
                }

                await dst.WriteAsync(buffer.AsMemory(0, n));
            }
        }

        await UploadAsync(termId, [path], dir, fallbackDir, announce: announce);
        return null;
    }

    /// <summary>A safe local file name for a downloaded image: the server's name, else the URL's, plus an extension from its type.</summary>
    internal static string DroppedFileName(Uri uri, string? disposition, string? mediaType)
    {
        var name = (disposition ?? Uri.UnescapeDataString(uri.Segments.LastOrDefault() ?? "")).Trim().Trim('"', '/');
        name = string.Concat(name.Select(ch => Path.GetInvalidFileNameChars().Contains(ch) || ch is '/' or '\\' or ':' ? '_' : ch));
        if (name is "" or "." or "..")
        {
            name = "image-" + DateTime.Now.ToString("yyyyMMdd-HHmmss");
        }

        if (name.Length > 120)
        {
            name = name[..120];
        }

        if (!Path.HasExtension(name) && mediaType is { } mt && mt.StartsWith("image/", StringComparison.OrdinalIgnoreCase))
        {
            name += "." + mt[6..].Replace("jpeg", "jpg").Replace("svg+xml", "svg").Split('+', ';')[0];
        }

        return name;
    }

    /// <summary>
    /// Files copied or cut in the files panel, pasted (or dropped) into a folder. Same server: the
    /// server copies or moves them itself, instantly. Another server: downloaded to a temp folder,
    /// then uploaded, with progress like any transfer; the originals stay (a copy, never a move).
    /// </summary>
    private async Task<object> PasteFilesAsync(string fromId, string toId, IReadOnlyList<string> paths, string dir, bool move)
    {
        var from = Term(fromId).Connection;
        var to = Term(toId).Connection;
        if (from.GroupAddress == to.GroupAddress && from.Profile.Port == to.Profile.Port)
        {
            var r = move
                ? await RemoteFileOps.MoveAsync(to, paths, dir, CancellationToken.None)
                : await RemoteFileOps.CopyAsync(to, paths, dir, CancellationToken.None);
            return new { done = r.Done, errors = r.Errors, transfer = (string?)null };
        }

        var temp = Path.Combine(_paths.TempDir, "copy-" + DateTime.Now.ToString("yyyyMMdd-HHmmss-fff"));
        var top = paths.Select(r => Path.Combine(temp, RemotePath.Name(r))).ToList();
        var id = _transfers.Download(from, paths, temp, doneId => _ = Task.Run(() => SafeUploadAsync(toId, top, dir, null, askHeavy: false)));
        return new { done = 0, errors = Array.Empty<string>(), transfer = id };
    }

    private async Task<object> PasteAsync(string termId, string? fallbackDir)
    {
        var clip = await _ui.ReadClipboardAsync(_paths.TempDir);
        if (clip.Kind == "files")
        {
            var xfer = await UploadAsync(termId, clip.Files, null, fallbackDir, announce: true);
            return new { kind = "files", count = clip.Files.Count, transfer = xfer };
        }

        return new { kind = clip.Kind, text = clip.Text };
    }

    // ---------------------------------------------------------------- ITerminalSink

    public void Output(string terminalId, string text) => _output.Enqueue(terminalId, text);

    public void CwdChanged(string terminalId, string cwd) => PostEvent("cwd", new { id = terminalId, cwd });

    public void Closed(string terminalId, string reason) =>
        // Background priority: queued after any output still waiting to be posted.
        _ui.RunOnUiLater(() => PostJson(new { op = "termClosed", id = terminalId, reason }));

    // ---------------------------------------------------------------- IConnectPrompts

    public async Task<bool> ConfirmHostKeyAsync(HostKeyInfo key, HostKeyStatus status, string? previousSha256)
    {
        var answer = await AskAsync("hostkey", new { key.Host, key.Port, key.Algorithm, key.Sha256, key.Bits, status = status.ToString(), previous = previousSha256 });
        return answer.ValueKind == JsonValueKind.True;
    }

    public async Task<SecretAnswer?> AskSecretAsync(string sessionName, string prompt, bool offerSave)
    {
        var answer = await AskAsync("secret", new { session = sessionName, prompt, offerSave });
        return answer.ValueKind == JsonValueKind.Object && answer.TryGetProperty("value", out var v) && v.GetString() is { } value
            ? new SecretAnswer(value, answer.TryGetProperty("save", out var s) && s.GetBoolean())
            : null;
    }

    public void Tell(string text) => PostEvent("toast", new { level = "info", text });

    private async Task<JsonElement> AskAsync(string kind, object data)
    {
        var id = Interlocked.Increment(ref _askSeq);
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        _asks[id] = tcs;
        PostJson(new { op = "ask", id, kind, data });
        try
        {
            return await tcs.Task.WaitAsync(TimeSpan.FromMinutes(5)).ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            _asks.TryRemove(id, out _);
            return default;
        }
    }

    // ---------------------------------------------------------------- helpers

    private void PostEvent(string op, object payload) => PostJson(new { op, data = payload });

    private void PostJson(object message)
    {
        var json = JsonSerializer.Serialize(message, Json);
        if (_ui.IsUiThread)
        {
            _ui.PostJson(json);
        }
        else
        {
            _ui.RunOnUi(() => _ui.PostJson(json));
        }
    }

    private TerminalSession Term(JsonElement p) => Term(Str(p, "term"));

    private TerminalSession Term(string id) =>
        _sessions.Get(id) ?? throw new InvalidOperationException("That terminal is no longer connected.");

    private static string Str(JsonElement p, string name) =>
        p.TryGetProperty(name, out var v) && v.GetString() is { } s ? s : throw new ArgumentException($"Missing '{name}'.");

    private static string? OptStr(JsonElement p, string name) =>
        p.ValueKind == JsonValueKind.Object && p.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static bool Flag(JsonElement p, string name) =>
        p.ValueKind == JsonValueKind.Object && p.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    private static List<string> StrList(JsonElement p, string name) =>
        p.GetProperty(name).EnumerateArray().Select(e => e.GetString()!).ToList();

    /// <summary>What went wrong in words a person can act on, instead of the system's message.</summary>
    internal static string Friendly(Exception ex) => ex switch
    {
        Renci.SshNet.Common.SshAuthenticationException when ex.Message.EndsWith("(publickey).", StringComparison.Ordinal) =>
            "Authentication failed: this server accepts only SSH keys, and no key was accepted. Choose the private key in Edit session › Authentication.",
        Renci.SshNet.Common.SshAuthenticationException when ex.Message.Contains("password", StringComparison.OrdinalIgnoreCase) =>
            "Wrong user name or password",
        Renci.SshNet.Common.SshAuthenticationException => "Authentication failed: " + ex.Message,
        Renci.SshNet.Common.SshOperationTimeoutException => "The server took too long to answer. Check the network or VPN",
        Renci.SshNet.Common.SshConnectionException => "Connection failed: " + ex.Message,
        System.Net.Sockets.SocketException se => se.SocketErrorCode switch
        {
            System.Net.Sockets.SocketError.ConnectionRefused => "The server refused the connection: is SSH running on that port?",
            System.Net.Sockets.SocketError.TimedOut or System.Net.Sockets.SocketError.HostUnreachable or System.Net.Sockets.SocketError.NetworkUnreachable or System.Net.Sockets.SocketError.HostDown =>
                "The server does not answer. Check the address, your network or VPN",
            System.Net.Sockets.SocketError.HostNotFound or System.Net.Sockets.SocketError.NoData or System.Net.Sockets.SocketError.TryAgain =>
                "Unknown host name. Check the spelling, or your DNS or VPN",
            System.Net.Sockets.SocketError.ConnectionReset or System.Net.Sockets.SocketError.ConnectionAborted => "The server closed the connection",
            _ => "Network error: " + ex.Message,
        },
        AggregateException { InnerException: { } inner } => Friendly(inner),
        _ => ex.Message,
    };

    public void Dispose()
    {
        System.Net.NetworkInformation.NetworkChange.NetworkAddressChanged -= OnNetworkChanged;
        _sync.Dispose();
        _editor.Dispose();
        _sessions.Dispose();
    }
}
