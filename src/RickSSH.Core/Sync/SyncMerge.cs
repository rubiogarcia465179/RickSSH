using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using RickSSH.Core.Import;
using RickSSH.Core.Profiles;
using RickSSH.Core.Security;

namespace RickSSH.Core.Sync;

/// <summary>One thing in the sync file: its content (null = deleted) and when it last changed.</summary>
public sealed class SyncItem
{
    public long Stamp { get; set; }
    public string? Value { get; set; }
}

public sealed class SyncFile
{
    /// <summary>"t:" session tab, "f:" folder, "s:" session, "x:" secret, each followed by its id.</summary>
    public Dictionary<string, SyncItem> Items { get; set; } = new();
}

/// <summary>What this computer had after its last sync; an empty hash = deleted.</summary>
public sealed class SyncMark
{
    public string Hash { get; set; } = "";
    public long Stamp { get; set; }
}

/// <summary>
/// Joins this computer's sessions with the shared file, item by item: the newest change of each one
/// wins, so edits to different sessions on two computers are both kept. A deletion is written down
/// as such; something merely missing from the file (an older copy came back) is added again, never
/// deleted here.
/// </summary>
internal static class SyncMerge
{
    /// <returns>Whether <paramref name="file"/> changed and has to be written.</returns>
    public static bool Run(ProfileStore store, CredentialVault vault, SyncFile file, Dictionary<string, SyncMark> state, bool secrets, long now)
    {
        var dirty = false;
        store.Update(doc =>
        {
            if (state.Count == 0)
            {
                AdoptIds(doc, file, vault);
            }

            var local = Items(doc, vault, secrets);
            var taken = new Dictionary<string, string?>();
            foreach (var key in local.Keys.Concat(state.Keys).Concat(file.Items.Keys).Distinct().ToList())
            {
                if (!secrets && key.StartsWith("x:", StringComparison.Ordinal))
                {
                    state.Remove(key); // the other computers' passwords stay in the file, untouched
                    continue;
                }

                var value = local.GetValueOrDefault(key);
                var hash = Hash(value);
                var mark = state.GetValueOrDefault(key);
                var remote = file.Items.GetValueOrDefault(key);
                long stamp;
                if (mark is not null && mark.Hash == hash)
                {
                    stamp = mark.Stamp;
                }
                else if (mark is null && value is null)
                {
                    stamp = 0;
                }
                else if (mark is null && remote is not null)
                {
                    stamp = 1; // first meeting: the shared copy is the reference
                }
                else if (mark is not null && value is null && remote is { Value: not null } && remote.Stamp > mark.Stamp)
                {
                    stamp = mark.Stamp; // deleted here, but edited elsewhere since: keep the edit
                }
                else
                {
                    stamp = Math.Max(now, (remote?.Stamp ?? 0) + 1); // also right when a computer's clock is wrong
                }

                if (remote is not null && remote.Stamp > stamp)
                {
                    taken[key] = remote.Value;
                    state[key] = new SyncMark { Stamp = remote.Stamp }; // hash: below, from what was really stored
                    continue;
                }

                if (remote is null || stamp > remote.Stamp)
                {
                    file.Items[key] = new SyncItem { Stamp = stamp, Value = value };
                    dirty = true;
                }

                state[key] = new SyncMark { Hash = hash, Stamp = stamp };
            }

            dirty |= DropOrphanSecrets(file, now);
            if (taken.Count > 0)
            {
                Apply(doc, vault, taken);
                var after = Items(doc, vault, secrets);
                foreach (var key in taken.Keys)
                {
                    state[key].Hash = Hash(after.GetValueOrDefault(key));
                }
            }

            return doc;
        });
        return dirty;
    }

    private static string Hash(string? value) => value is null ? "" : Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value)));

    private static Dictionary<string, string> Items(ProfileDocument doc, CredentialVault vault, bool secrets)
    {
        var items = new Dictionary<string, string>();
        foreach (var t in doc.Spaces)
        {
            items["t:" + t.Id] = JsonSerializer.Serialize(t, CoreJson.Default.SessionSpace);
        }

        foreach (var f in doc.Folders)
        {
            // Open or closed is each computer's own business.
            var shared = new SessionFolder { Id = f.Id, Name = f.Name, ParentId = f.ParentId, SpaceId = f.SpaceId, SortOrder = f.SortOrder };
            items["f:" + f.Id] = JsonSerializer.Serialize(shared, CoreJson.Default.SessionFolder);
        }

        foreach (var s in doc.Sessions)
        {
            var shared = JsonSerializer.Deserialize(JsonSerializer.SerializeToUtf8Bytes(s, CoreJson.Default.SessionProfile), CoreJson.Default.SessionProfile)!;
            shared.LastConnected = null;
            shared.HasSavedPassword = shared.HasSavedPassphrase = shared.HasVaultKey = false;
            shared.Bridges.ForEach(b => b.HasSavedPassword = false);
            items["s:" + s.Id] = JsonSerializer.Serialize(shared, CoreJson.Default.SessionProfile);
            if (!secrets)
            {
                continue;
            }

            foreach (var name in ProfileExporter.SecretKeysOf(s))
            {
                if (vault.Get(name) is { } v)
                {
                    items["x:" + name] = v;
                }
            }
        }

        return items;
    }

    /// <summary>The secrets of a deleted session leave the file, also when the computer that deleted it doesn't sync secrets.</summary>
    private static bool DropOrphanSecrets(SyncFile file, long now)
    {
        var dropped = false;
        foreach (var (key, item) in file.Items.Where(i => i.Value.Value is not null && i.Key.StartsWith("x:", StringComparison.Ordinal)))
        {
            if (file.Items.GetValueOrDefault("s:" + key[2..].Split(':')[0])?.Value is null)
            {
                item.Value = null;
                item.Stamp = Math.Max(now, item.Stamp + 1);
                dropped = true;
            }
        }

        return dropped;
    }

    private static void Apply(ProfileDocument doc, CredentialVault vault, Dictionary<string, string?> taken)
    {
        foreach (var (key, value) in taken)
        {
            var id = key[2..];
            switch (key[..2])
            {
                case "t:":
                    Put(doc.Spaces, t => t.Id == id, value is null ? null : JsonSerializer.Deserialize(value, CoreJson.Default.SessionSpace), (_, _) => { });
                    break;
                case "f:":
                    Put(doc.Folders, f => f.Id == id, value is null ? null : JsonSerializer.Deserialize(value, CoreJson.Default.SessionFolder), (mine, f) => f.Expanded = mine.Expanded);
                    break;
                case "s:":
                    if (value is null)
                    {
                        vault.DeleteAllFor(id);
                    }

                    Put(doc.Sessions, s => s.Id == id, value is null ? null : JsonSerializer.Deserialize(value, CoreJson.Default.SessionProfile), (mine, s) => s.LastConnected = mine.LastConnected);
                    break;
                case "x:":
                    vault.Set(id, value);
                    break;
            }
        }

        Repair(doc);
        foreach (var s in doc.Sessions)
        {
            s.HasSavedPassword = vault.Has(SecretKeys.Password(s.Id));
            s.HasSavedPassphrase = vault.Has(SecretKeys.Passphrase(s.Id));
            s.HasVaultKey = vault.Has(SecretKeys.PrivateKey(s.Id));
            s.Bridges.ForEach(b => b.HasSavedPassword = vault.Has(SecretKeys.Password(BridgeHop.SecretId(s.Id, b.Id))));
        }
    }

    private static void Put<T>(List<T> list, Predicate<T> same, T? value, Action<T, T> keepMine)
        where T : class
    {
        var i = list.FindIndex(same);
        if (value is null)
        {
            if (i >= 0)
            {
                list.RemoveAt(i);
            }
        }
        else if (i >= 0)
        {
            keepMine(list[i], value);
            list[i] = value;
        }
        else
        {
            list.Add(value);
        }
    }

    /// <summary>Two sets of changes can each be right and not fit together: a session moved into a folder deleted elsewhere.</summary>
    private static void Repair(ProfileDocument doc)
    {
        var spaces = doc.Spaces.Select(t => t.Id).ToHashSet();
        var folders = doc.Folders.ToDictionary(f => f.Id);
        foreach (var f in doc.Folders)
        {
            if (f.ParentId is not null && !folders.ContainsKey(f.ParentId))
            {
                f.ParentId = null;
            }

            var seen = new HashSet<string> { f.Id };
            for (var p = f.ParentId; p is not null; p = folders.GetValueOrDefault(p)?.ParentId)
            {
                if (!seen.Add(p))
                {
                    f.ParentId = null; // moved into each other on two computers
                    break;
                }
            }
        }

        foreach (var f in doc.Folders)
        {
            // A folder and everything in it share a tab: the topmost folder's.
            var top = f;
            while (top.ParentId is not null)
            {
                top = folders[top.ParentId];
            }

            f.SpaceId = top.SpaceId is not null && spaces.Contains(top.SpaceId) ? top.SpaceId : null;
        }

        var sessions = doc.Sessions.Select(s => s.Id).ToHashSet();
        foreach (var s in doc.Sessions)
        {
            if (s.FolderId is not null && folders.TryGetValue(s.FolderId, out var folder))
            {
                s.SpaceId = folder.SpaceId;
            }
            else
            {
                s.FolderId = null;
                s.SpaceId = s.SpaceId is not null && spaces.Contains(s.SpaceId) ? s.SpaceId : null;
            }

            s.JumpSessionId = s.JumpSessionId is not null && sessions.Contains(s.JumpSessionId) ? s.JumpSessionId : null;
            s.Bridges.RemoveAll(b => b.SessionId is not null && !sessions.Contains(b.SessionId));
        }
    }

    /// <summary>
    /// The first sync of a computer that already has some of the shared sessions (every installation
    /// starts with a "Work" tab; an export brought the rest): the same thing takes the shared id
    /// instead of appearing twice.
    /// </summary>
    private static void AdoptIds(ProfileDocument doc, SyncFile file, CredentialVault vault)
    {
        List<T> Shared<T>(string prefix, System.Text.Json.Serialization.Metadata.JsonTypeInfo<T> type) =>
            file.Items.Where(i => i.Value.Value is not null && i.Key.StartsWith(prefix, StringComparison.Ordinal))
                .Select(i => JsonSerializer.Deserialize(i.Value.Value!, type)!).ToList();

        var spaces = Shared("t:", CoreJson.Default.SessionSpace);
        foreach (var t in doc.Spaces)
        {
            if (spaces.FirstOrDefault(x => x.Name.Equals(t.Name, StringComparison.OrdinalIgnoreCase)) is { } same && doc.Spaces.All(x => x.Id != same.Id))
            {
                doc.Folders.Where(f => f.SpaceId == t.Id).ToList().ForEach(f => f.SpaceId = same.Id);
                doc.Sessions.Where(s => s.SpaceId == t.Id).ToList().ForEach(s => s.SpaceId = same.Id);
                t.Id = same.Id;
            }
        }

        var folders = Shared("f:", CoreJson.Default.SessionFolder);
        void Adopt(string? parent)
        {
            foreach (var f in doc.Folders.Where(f => f.ParentId == parent).ToList())
            {
                if (folders.FirstOrDefault(x => x.Name == f.Name && x.ParentId == parent && x.SpaceId == f.SpaceId) is { } same && doc.Folders.All(x => x.Id != same.Id))
                {
                    doc.Folders.Where(x => x.ParentId == f.Id).ToList().ForEach(x => x.ParentId = same.Id);
                    doc.Sessions.Where(s => s.FolderId == f.Id).ToList().ForEach(s => s.FolderId = same.Id);
                    f.Id = same.Id;
                }

                Adopt(f.Id);
            }
        }

        Adopt(null);

        var sessions = Shared("s:", CoreJson.Default.SessionProfile);
        foreach (var s in doc.Sessions)
        {
            if (sessions.FirstOrDefault(x => x.Name == s.Name && x.Host == s.Host && x.Port == s.Port && x.Username == s.Username) is { } same && doc.Sessions.All(x => x.Id != same.Id))
            {
                var old = s.Id;
                vault.CopyAll(old, same.Id);
                vault.DeleteAllFor(old);
                doc.Sessions.Where(x => x.JumpSessionId == old).ToList().ForEach(x => x.JumpSessionId = same.Id);
                doc.Sessions.SelectMany(x => x.Bridges).Where(b => b.SessionId == old).ToList().ForEach(b => b.SessionId = same.Id);
                s.Id = same.Id;
            }
        }
    }
}
