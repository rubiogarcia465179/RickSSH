using System.Text.Json;

namespace RickSSH.Core.Security;

public enum HostKeyStatus
{
    Trusted,
    Unknown,
    Changed,
}

public sealed record HostKeyInfo(string Host, int Port, string Algorithm, string Sha256, int Bits);

public sealed class KnownHostEntry
{
    public string Algorithm { get; set; } = "";
    public string Sha256 { get; set; } = "";
    public DateTimeOffset Added { get; set; } = DateTimeOffset.Now;
}

/// <summary>
/// RickSSH's own trust-on-first-use host key store. It deliberately does not write to
/// ~/.ssh/known_hosts, so nothing outside the app's folder changes on this PC.
/// </summary>
public sealed class KnownHostsStore
{
    private readonly string _path;
    private readonly object _gate = new();
    private readonly Dictionary<string, List<KnownHostEntry>> _hosts;

    public KnownHostsStore(string path)
    {
        _path = path;
        _hosts = File.Exists(path)
            ? JsonSerializer.Deserialize(File.ReadAllText(path), CoreJson.Default.DictionaryStringListKnownHostEntry) ?? new()
            : new();
    }

    public static string Key(string host, int port) => $"[{host.Trim().ToLowerInvariant()}]:{port}";

    public HostKeyStatus Check(HostKeyInfo key, out string? previousSha256)
    {
        previousSha256 = null;
        lock (_gate)
        {
            if (!_hosts.TryGetValue(Key(key.Host, key.Port), out var entries) || entries.Count == 0)
            {
                return HostKeyStatus.Unknown;
            }

            var sameAlg = entries.FirstOrDefault(e => e.Algorithm == key.Algorithm);
            if (sameAlg is null)
            {
                // A different key type for a known host: treat as changed (the server offered
                // something we have never seen for it), but report what we trusted before.
                previousSha256 = entries[0].Sha256;
                return HostKeyStatus.Changed;
            }

            if (sameAlg.Sha256 == key.Sha256)
            {
                return HostKeyStatus.Trusted;
            }

            previousSha256 = sameAlg.Sha256;
            return HostKeyStatus.Changed;
        }
    }

    public void Trust(HostKeyInfo key)
    {
        lock (_gate)
        {
            var k = Key(key.Host, key.Port);
            if (!_hosts.TryGetValue(k, out var entries))
            {
                _hosts[k] = entries = new List<KnownHostEntry>();
            }

            entries.RemoveAll(e => e.Algorithm == key.Algorithm);
            entries.Add(new KnownHostEntry { Algorithm = key.Algorithm, Sha256 = key.Sha256 });
            Save();
        }
    }

    public bool Forget(string host, int port)
    {
        lock (_gate)
        {
            var removed = _hosts.Remove(Key(host, port));
            if (removed)
            {
                Save();
            }

            return removed;
        }
    }

    private void Save() => AtomicFile.WriteAllText(_path, JsonSerializer.Serialize(_hosts, CoreJson.Default.DictionaryStringListKnownHostEntry));
}
