using System.Security.Cryptography;
using System.Text.Json;
using RickSSH.Core.Import;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;

namespace RickSSH.Core.Sync;

public sealed class SyncConfig
{
    public string Folder { get; set; } = "";
    public bool IncludeSecrets { get; set; }
}

public sealed record SyncStatus(bool Enabled, string? Folder, bool IncludeSecrets, DateTimeOffset? LastSync, string? Error);

/// <summary>
/// Keeps the sessions of several computers the same through one encrypted file in a folder that
/// something else already copies between them (OneDrive, Dropbox, Syncthing, a network share).
/// There is no RickSSH server, and whoever runs the folder sees only ciphertext.
/// </summary>
public sealed class SessionSync : IDisposable
{
    public const string FileName = "rickssh-sync.rickssh";
    public const int MinPassphrase = 12;

    private const string Format = "rickssh-sync";
    private const string PassphraseKey = "sync:passphrase";
    private const string StateKey = "sync:state";

    // Notices from a folder can get lost (network shares), so it also looks from time to time.
    private static readonly TimeSpan Interval = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan Settle = TimeSpan.FromSeconds(2);

    private readonly string _configPath;
    private readonly ProfileStore _store;
    private readonly CredentialVault _vault;
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly Timer _timer;
    private FileSystemWatcher? _watcher;
    private SyncConfig? _config;
    private DateTimeOffset? _lastSync;
    private string? _error;
    private volatile bool _disposed;

    // Deriving the key is slow on purpose; once per salt is enough.
    private (string Salt, int Iterations, string Passphrase, byte[] Key)? _key;

    public SessionSync(string configPath, ProfileStore store, CredentialVault vault)
    {
        _configPath = configPath;
        _store = store;
        _vault = vault;
        _timer = new Timer(_ => _ = SyncQuietlyAsync());
    }

    /// <summary>It stopped working (once per problem, not at every attempt).</summary>
    public event Action<string>? Failed;

    public SyncStatus Status => new(_config is not null, _config?.Folder, _config?.IncludeSecrets ?? false, _lastSync, _error);

    /// <summary>Reads the configuration and starts, if sync is on.</summary>
    public void Start()
    {
        try
        {
            _config = File.Exists(_configPath) ? JsonSerializer.Deserialize(File.ReadAllText(_configPath), CoreJson.Default.SyncConfig) : null;
        }
        catch (Exception ex) when (ex is JsonException or IOException)
        {
            _config = null;
        }

        _store.Changed += Schedule;
        if (_config is not null)
        {
            Watch();
            Schedule();
        }
    }

    /// <summary>Turns sync on (or changes it). Nothing is kept unless the first sync works, so a wrong passphrase changes nothing.</summary>
    public async Task EnableAsync(string folder, string? passphrase, bool includeSecrets)
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            passphrase = string.IsNullOrEmpty(passphrase) ? _vault.Get(PassphraseKey) : passphrase;
            if (passphrase is null || passphrase.Length < MinPassphrase)
            {
                throw new ArgumentException($"Use a passphrase of at least {MinPassphrase} characters: the file is only as safe as it is.");
            }

            if (!Directory.Exists(folder))
            {
                throw new DirectoryNotFoundException("That folder does not exist.");
            }

            var config = new SyncConfig { Folder = folder, IncludeSecrets = includeSecrets };
            // Another folder is another set of sessions to join with.
            var state = _config?.Folder == folder ? LoadState() : new();
            await Task.Run(() => SyncOnce(config, passphrase, state)).ConfigureAwait(false);
            _vault.Set(PassphraseKey, passphrase);
            AtomicFile.WriteAllText(_configPath, JsonSerializer.Serialize(config, CoreJson.Default.SyncConfig));
            _config = config;
            Watch();
        }
        finally
        {
            _gate.Release();
        }
    }

    /// <summary>Stops syncing on this computer. Its sessions and the shared file stay as they are.</summary>
    public async Task DisableAsync()
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            _config = null;
            _key = null;
            _error = null;
            _lastSync = null;
            _watcher?.Dispose();
            _watcher = null;
            _timer.Change(Timeout.Infinite, Timeout.Infinite);
            File.Delete(_configPath);
            _vault.Set(PassphraseKey, null);
            _vault.Set(StateKey, null);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task SyncNowAsync()
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (_config is not { } config)
            {
                return;
            }

            try
            {
                if (!Directory.Exists(config.Folder))
                {
                    throw new DirectoryNotFoundException("The sync folder is not there: " + config.Folder);
                }

                var passphrase = _vault.Get(PassphraseKey) ?? throw new InvalidOperationException("The sync passphrase is missing: set up sync again.");
                await Task.Run(() => SyncOnce(config, passphrase, LoadState())).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                _error = ex.Message;
                throw;
            }
        }
        finally
        {
            _gate.Release();
        }
    }

    private void SyncOnce(SyncConfig config, string passphrase, Dictionary<string, SyncMark> state)
    {
        var path = Path.Combine(config.Folder, FileName);
        for (var attempt = 0; ; attempt++)
        {
            var text = File.Exists(path) ? File.ReadAllText(path) : null;
            var file = text is null ? new SyncFile() : Decrypt(text, passphrase);
            var write = SyncMerge.Run(_store, _vault, file, state, config.IncludeSecrets, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            SaveState(state);
            if (write)
            {
                // Another computer wrote it meanwhile (a network share): join with that one first.
                if (attempt < 3 && (File.Exists(path) ? File.ReadAllText(path) : null) != text)
                {
                    continue;
                }

                AtomicFile.WriteAllText(path, Encrypt(file, passphrase));
            }

            _lastSync = DateTimeOffset.Now;
            _error = null;
            return;
        }
    }

    private SyncFile Decrypt(string text, string passphrase)
    {
        ExportBundle bundle;
        try
        {
            bundle = ProfileExporter.Parse(text, Format);
        }
        catch (JsonException)
        {
            throw new InvalidDataException("The sync file is damaged or still being copied.");
        }

        try
        {
            var plain = ProfileExporter.Open(bundle, KeyFor(bundle.Salt, bundle.Iterations, passphrase));
            try
            {
                return JsonSerializer.Deserialize(plain, CoreJson.Default.SyncFile) ?? new SyncFile();
            }
            finally
            {
                CryptographicOperations.ZeroMemory(plain);
            }
        }
        catch (CryptographicException)
        {
            throw new InvalidOperationException("Wrong passphrase for the sync file in that folder.");
        }
    }

    private string Encrypt(SyncFile file, string passphrase)
    {
        // The same salt as the file being replaced, so no computer has to derive the key again. The nonce is always new.
        var salt = _key is { } k && k.Iterations == ProfileExporter.Iterations && k.Passphrase == passphrase ? k.Salt : Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));
        var plain = JsonSerializer.SerializeToUtf8Bytes(file, CoreJson.Default.SyncFile);
        try
        {
            return ProfileExporter.Seal(plain, KeyFor(salt, ProfileExporter.Iterations, passphrase), Convert.FromBase64String(salt), Format);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    private byte[] KeyFor(string salt, int iterations, string passphrase)
    {
        if (_key is { } k && k.Salt == salt && k.Iterations == iterations && k.Passphrase == passphrase)
        {
            return k.Key;
        }

        var key = ProfileExporter.DeriveKey(passphrase, Convert.FromBase64String(salt), iterations);
        _key = (salt, iterations, passphrase, key);
        return key;
    }

    // In the vault, encrypted: it holds hashes of passwords.
    private Dictionary<string, SyncMark> LoadState() =>
        _vault.Get(StateKey) is { } json ? JsonSerializer.Deserialize(json, CoreJson.Default.DictionaryStringSyncMark) ?? new() : new();

    private void SaveState(Dictionary<string, SyncMark> state)
    {
        var json = JsonSerializer.Serialize(state, CoreJson.Default.DictionaryStringSyncMark);
        if (json != _vault.Get(StateKey))
        {
            _vault.Set(StateKey, json);
        }
    }

    private void Schedule()
    {
        if (_config is not null && !_disposed)
        {
            _timer.Change(Settle, Interval);
        }
    }

    private async Task SyncQuietlyAsync()
    {
        var before = _error;
        try
        {
            await SyncNowAsync().ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            if (!_disposed && ex.Message != before)
            {
                Failed?.Invoke(ex.Message);
            }
        }
    }

    private void Watch()
    {
        _watcher?.Dispose();
        _watcher = null;
        try
        {
            var w = new FileSystemWatcher(_config!.Folder, FileName) { NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.Size };
            w.Changed += (_, _) => Schedule();
            w.Created += (_, _) => Schedule();
            w.Renamed += (_, _) => Schedule();
            w.EnableRaisingEvents = true;
            _watcher = w;
        }
        catch (Exception ex) when (ex is ArgumentException or IOException)
        {
            // The folder is not there now (a drive not connected): the timer keeps looking.
        }
    }

    public void Dispose()
    {
        _disposed = true;
        _store.Changed -= Schedule;
        _watcher?.Dispose();
        _timer.Dispose();
    }
}
