using System.Text.Json;

namespace RickSSH.Core.Profiles;

/// <summary>
/// The saved sessions and their folder tree, persisted as JSON. Secrets are never stored here:
/// they live in the <see cref="Security.CredentialVault"/>, keyed by session id.
/// </summary>
public sealed class ProfileStore
{
    private readonly string _path;
    private readonly object _gate = new();
    private ProfileDocument _doc;
    private readonly Dictionary<string, SessionProfile> _transient = new();

    private ProfileStore(string path, ProfileDocument doc)
    {
        _path = path;
        _doc = doc;
    }

    /// <summary>Raised after every change (on the calling thread).</summary>
    public event Action? Changed;

    public static ProfileStore Load(string path)
    {
        ProfileDocument doc;
        try
        {
            doc = File.Exists(path)
                ? JsonSerializer.Deserialize(File.ReadAllText(path), CoreJson.Default.ProfileDocument) ?? new ProfileDocument()
                : new ProfileDocument { Version = 1 }; // first run: migrated below like an old file
        }
        catch (JsonException)
        {
            // Keep the unreadable file for the user and start clean rather than refusing to start.
            File.Copy(path, path + ".corrupt-" + DateTime.Now.ToString("yyyyMMddHHmmss"), overwrite: true);
            doc = new ProfileDocument();
        }

        if (doc.Version < 2)
        {
            // v1 -> v2: introduce session tabs with the usual starting set.
            doc.Spaces.AddRange(new[] { "Work", "Home", "Local", "VPN" }.Select(n => new SessionSpace { Name = n }));
            doc.Version = ProfileDocument.CurrentVersion;
        }

        return new ProfileStore(path, doc);
    }

    /// <summary>A deep copy that callers may read freely.</summary>
    public ProfileDocument Snapshot()
    {
        lock (_gate)
        {
            return Clone(_doc);
        }
    }

    public SessionProfile? Get(string id)
    {
        lock (_gate)
        {
            var p = _doc.Sessions.FirstOrDefault(s => s.Id == id) ?? _transient.GetValueOrDefault(id);
            return p is null ? null : Clone(p);
        }
    }

    /// <summary>
    /// Quick connect: a session that lives only while the app runs. It is not in the list, not
    /// saved, and no password is ever stored for it; saving it (Upsert) makes it a normal session.
    /// </summary>
    public SessionProfile AddTransient(SessionProfile profile)
    {
        Validate(profile);
        lock (_gate)
        {
            _transient[profile.Id] = Clone(profile);
        }

        return Clone(profile);
    }

    public bool IsTransient(string id)
    {
        lock (_gate)
        {
            return _transient.ContainsKey(id);
        }
    }

    public SessionProfile Upsert(SessionProfile profile)
    {
        Validate(profile);
        if (profile.LocalShell is not null)
        {
            throw new ArgumentException("A shell of this computer is not saved as a session.");
        }

        lock (_gate)
        {
            if (profile.FolderId is not null && _doc.Folders.All(f => f.Id != profile.FolderId))
            {
                profile.FolderId = null;
            }

            if (profile.FolderId is not null)
            {
                profile.SpaceId = _doc.Folders.First(f => f.Id == profile.FolderId).SpaceId;
            }
            else if (profile.SpaceId is not null && _doc.Spaces.All(sp => sp.Id != profile.SpaceId))
            {
                profile.SpaceId = null;
            }

            _transient.Remove(profile.Id); // a quick-connect session you chose to keep
            var i = _doc.Sessions.FindIndex(s => s.Id == profile.Id);
            var copy = Clone(profile);
            if (i >= 0)
            {
                _doc.Sessions[i] = copy;
            }
            else
            {
                // New sessions go last in their folder (for the custom order).
                copy.SortOrder = NextOrderLocked(copy.FolderId, copy.SpaceId);
                _doc.Sessions.Add(copy);
            }

            SaveLocked();
        }

        Changed?.Invoke();
        return Clone(profile);
    }

    /// <summary>Copies a session under a new id. The caller copies its secrets.</summary>
    public SessionProfile Duplicate(string id)
    {
        SessionProfile copy;
        lock (_gate)
        {
            var src = _doc.Sessions.FirstOrDefault(s => s.Id == id) ?? throw new KeyNotFoundException(id);
            copy = Clone(src);
            copy.Id = Ids.New();
            copy.Name = UniqueName(src.Name + " (copy)", src.FolderId);
            copy.LastConnected = null;
            foreach (var t in copy.Tunnels)
            {
                t.Id = Ids.New();
            }

            _doc.Sessions.Add(Clone(copy));
            SaveLocked();
        }

        Changed?.Invoke();
        return copy;
    }

    public bool DeleteSession(string id)
    {
        bool removed;
        lock (_gate)
        {
            removed = _doc.Sessions.RemoveAll(s => s.Id == id) > 0;
            foreach (var s in _doc.Sessions.Where(s => s.JumpSessionId == id))
            {
                s.JumpSessionId = null;
            }

            foreach (var s in _doc.Sessions)
            {
                s.Bridges.RemoveAll(b => b.SessionId == id);
            }

            if (removed)
            {
                SaveLocked();
            }
        }

        if (removed)
        {
            Changed?.Invoke();
        }

        return removed;
    }

    public void RenameSession(string id, string name) => MutateSession(id, s => s.Name = RequireName(name));

    public void MoveSession(string id, string? folderId)
    {
        lock (_gate)
        {
            if (folderId is not null && _doc.Folders.All(f => f.Id != folderId))
            {
                throw new KeyNotFoundException(folderId);
            }
        }

        string? space = null;
        lock (_gate)
        {
            space = folderId is null ? null : _doc.Folders.First(f => f.Id == folderId).SpaceId;
        }

        MutateSession(id, s =>
        {
            if (folderId is not null || s.FolderId is not null)
            {
                // Into a folder: adopt its tab. Out to the top level: stay in the current tab.
                s.SpaceId = folderId is null ? s.SpaceId : space;
            }

            s.FolderId = folderId;
        });
    }

    public void Touch(string id) => MutateSession(id, s => s.LastConnected = DateTimeOffset.Now);

    public void SetBridgePasswordFlag(string id, string hopId, bool saved) =>
        MutateSession(id, s =>
        {
            foreach (var b in s.Bridges.Where(b => b.Id == hopId))
            {
                b.HasSavedPassword = saved;
            }
        });

    public void SetSecretFlags(string id, bool password, bool passphrase, bool vaultKey) =>
        MutateSession(id, s =>
        {
            s.HasSavedPassword = password;
            s.HasSavedPassphrase = passphrase;
            s.HasVaultKey = vaultKey;
        });

    public SessionFolder AddFolder(string name, string? parentId, string? spaceId = null)
    {
        var folder = new SessionFolder { Name = RequireName(name), ParentId = parentId, SpaceId = spaceId };
        lock (_gate)
        {
            if (parentId is not null)
            {
                folder.SpaceId = (_doc.Folders.FirstOrDefault(f => f.Id == parentId) ?? throw new KeyNotFoundException(parentId)).SpaceId;
            }
            else if (spaceId is not null && _doc.Spaces.All(sp => sp.Id != spaceId))
            {
                folder.SpaceId = null;
            }

            folder.SortOrder = NextOrderLocked(folder.ParentId, folder.SpaceId);
            _doc.Folders.Add(folder);
            SaveLocked();
        }

        Changed?.Invoke();
        return Clone(folder);
    }

    public void RenameFolder(string id, string name) => MutateFolder(id, f => f.Name = RequireName(name));

    public void SetFolderExpanded(string id, bool expanded) => MutateFolder(id, f => f.Expanded = expanded);

    public void MoveFolder(string id, string? newParentId)
    {
        lock (_gate)
        {
            // Refuse to move a folder into itself or one of its descendants.
            for (var p = newParentId; p is not null; p = _doc.Folders.FirstOrDefault(f => f.Id == p)?.ParentId)
            {
                if (p == id)
                {
                    throw new InvalidOperationException("A folder cannot be moved into itself.");
                }
            }
        }

        lock (_gate)
        {
            var folder = _doc.Folders.FirstOrDefault(f => f.Id == id) ?? throw new KeyNotFoundException(id);
            folder.ParentId = newParentId;
            if (newParentId is not null)
            {
                ApplySpaceLocked(id, _doc.Folders.First(f => f.Id == newParentId).SpaceId);
            }

            SaveLocked();
        }

        Changed?.Invoke();
    }

    // ---------------------------------------------------------------- session tabs (spaces)

    public SessionSpace AddSpace(string name)
    {
        var space = new SessionSpace { Name = RequireName(name) };
        lock (_gate)
        {
            _doc.Spaces.Add(space);
            SaveLocked();
        }

        Changed?.Invoke();
        return new SessionSpace { Id = space.Id, Name = space.Name };
    }

    public void RenameSpace(string id, string name)
    {
        lock (_gate)
        {
            (_doc.Spaces.FirstOrDefault(sp => sp.Id == id) ?? throw new KeyNotFoundException(id)).Name = RequireName(name);
            SaveLocked();
        }

        Changed?.Invoke();
    }

    /// <summary>Removes a tab. Its folders and sessions are kept and show under "All".</summary>
    public void DeleteSpace(string id)
    {
        lock (_gate)
        {
            if (_doc.Spaces.RemoveAll(sp => sp.Id == id) == 0)
            {
                return;
            }

            foreach (var f in _doc.Folders.Where(f => f.SpaceId == id))
            {
                f.SpaceId = null;
            }

            foreach (var s in _doc.Sessions.Where(s => s.SpaceId == id))
            {
                s.SpaceId = null;
            }

            SaveLocked();
        }

        Changed?.Invoke();
    }

    /// <summary>Moves a tab to a new position (0-based).</summary>
    public void MoveSpace(string id, int index)
    {
        lock (_gate)
        {
            var space = _doc.Spaces.FirstOrDefault(sp => sp.Id == id) ?? throw new KeyNotFoundException(id);
            _doc.Spaces.Remove(space);
            _doc.Spaces.Insert(Math.Clamp(index, 0, _doc.Spaces.Count), space);
            SaveLocked();
        }

        Changed?.Invoke();
    }

    /// <summary>
    /// Puts a session into a tab (dropping it on the tab). If its folder belongs to another tab it
    /// moves to the top level of the new tab, like dragging a file to another drive.
    /// </summary>
    public void AssignSessionToSpace(string id, string? spaceId)
    {
        lock (_gate)
        {
            CheckSpace(spaceId);
            var s = _doc.Sessions.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
            if (s.FolderId is not null && _doc.Folders.First(f => f.Id == s.FolderId).SpaceId != spaceId)
            {
                s.FolderId = null;
            }

            s.SpaceId = spaceId;
            SaveLocked();
        }

        Changed?.Invoke();
    }

    /// <summary>Moves a folder, with everything inside, into a tab (as a top-level folder there).</summary>
    public void AssignFolderToSpace(string id, string? spaceId)
    {
        lock (_gate)
        {
            CheckSpace(spaceId);
            var f = _doc.Folders.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
            if (f.ParentId is not null && _doc.Folders.First(p => p.Id == f.ParentId).SpaceId != spaceId)
            {
                f.ParentId = null;
            }

            ApplySpaceLocked(id, spaceId);
            SaveLocked();
        }

        Changed?.Invoke();
    }

    private void CheckSpace(string? spaceId)
    {
        if (spaceId is not null && _doc.Spaces.All(sp => sp.Id != spaceId))
        {
            throw new KeyNotFoundException(spaceId);
        }
    }

    /// <summary>Sets the tab of a folder, all its subfolders and every session inside them.</summary>
    private void ApplySpaceLocked(string folderId, string? spaceId)
    {
        var tree = new HashSet<string> { folderId };
        bool grew;
        do
        {
            grew = false;
            foreach (var f in _doc.Folders)
            {
                if (f.ParentId is not null && tree.Contains(f.ParentId) && tree.Add(f.Id))
                {
                    grew = true;
                }
            }
        }
        while (grew);

        foreach (var f in _doc.Folders.Where(f => tree.Contains(f.Id)))
        {
            f.SpaceId = spaceId;
        }

        foreach (var s in _doc.Sessions.Where(s => s.FolderId is not null && tree.Contains(s.FolderId)))
        {
            s.SpaceId = spaceId;
        }
    }

    /// <summary>Deletes a folder, its subfolders and their sessions. Returns the deleted session ids.</summary>
    public IReadOnlyList<string> DeleteFolder(string id)
    {
        List<string> deletedSessions;
        lock (_gate)
        {
            var doomed = new HashSet<string> { id };
            bool grew;
            do
            {
                grew = false;
                foreach (var f in _doc.Folders)
                {
                    if (f.ParentId is not null && doomed.Contains(f.ParentId) && doomed.Add(f.Id))
                    {
                        grew = true;
                    }
                }
            }
            while (grew);

            deletedSessions = _doc.Sessions.Where(s => s.FolderId is not null && doomed.Contains(s.FolderId)).Select(s => s.Id).ToList();
            _doc.Sessions.RemoveAll(s => deletedSessions.Contains(s.Id));
            _doc.Folders.RemoveAll(f => doomed.Contains(f.Id));
            foreach (var s in _doc.Sessions.Where(s => s.JumpSessionId is not null && deletedSessions.Contains(s.JumpSessionId)))
            {
                s.JumpSessionId = null;
            }

            foreach (var s in _doc.Sessions)
            {
                s.Bridges.RemoveAll(b => b.SessionId is not null && deletedSessions.Contains(b.SessionId));
            }

            SaveLocked();
        }

        Changed?.Invoke();
        return deletedSessions;
    }

    /// <summary>Changes the whole document in one step (sync). Saved and announced only if something changed.</summary>
    internal void Update(Func<ProfileDocument, ProfileDocument> change)
    {
        lock (_gate)
        {
            var before = JsonSerializer.Serialize(_doc, CoreJson.Default.ProfileDocument);
            var next = change(Clone(_doc));
            if (JsonSerializer.Serialize(next, CoreJson.Default.ProfileDocument) == before)
            {
                return;
            }

            _doc = next;
            SaveLocked();
        }

        Changed?.Invoke();
    }

    /// <summary>Adds many sessions at once (import). Returns how many were added.</summary>
    public int AddMany(IEnumerable<SessionProfile> sessions, string? folderName)
    {
        var list = sessions.ToList();
        if (list.Count == 0)
        {
            return 0;
        }

        lock (_gate)
        {
            string? folderId = null;
            if (folderName is not null)
            {
                var folder = _doc.Folders.FirstOrDefault(f => f.ParentId is null && f.Name == folderName);
                if (folder is null)
                {
                    folder = new SessionFolder { Name = folderName };
                    _doc.Folders.Add(folder);
                }

                folderId = folder.Id;
            }

            foreach (var s in list)
            {
                s.FolderId ??= folderId;
                _doc.Sessions.Add(Clone(s));
            }

            SaveLocked();
        }

        Changed?.Invoke();
        return list.Count;
    }

    /// <summary>
    /// Adds imported sessions with the same folder structure they had, such as MobaXterm's. Folder paths use "\" or
    /// "/", and null means the top level. A session that matches an existing one's name, host, port and username is
    /// skipped, so importing twice doesn't create duplicates. Returns how many were added.
    /// </summary>
    public int ImportTree(IEnumerable<(SessionProfile Session, string? Folder)> items)
    {
        var added = 0;
        lock (_gate)
        {
            foreach (var (session, folderPath) in items)
            {
                if (_doc.Sessions.Any(x => x.Name == session.Name && x.Host == session.Host && x.Port == session.Port && x.Username == session.Username))
                {
                    continue;
                }

                string? folderId = null;
                foreach (var part in (folderPath ?? "").Split('\\', '/').Select(p => p.Trim()).Where(p => p.Length > 0))
                {
                    var parentId = folderId;
                    var folder = _doc.Folders.FirstOrDefault(f => f.ParentId == parentId && f.Name == part);
                    if (folder is null)
                    {
                        folder = new SessionFolder { Name = part, ParentId = parentId };
                        _doc.Folders.Add(folder);
                    }

                    folderId = folder.Id;
                }

                var copy = Clone(session);
                copy.FolderId = folderId;
                copy.SpaceId = null;
                _doc.Sessions.Add(copy);
                added++;
            }

            if (added > 0)
            {
                SaveLocked();
            }
        }

        if (added > 0)
        {
            Changed?.Invoke();
        }

        return added;
    }

    private void MutateSession(string id, Action<SessionProfile> change)
    {
        lock (_gate)
        {
            if (_transient.TryGetValue(id, out var t))
            {
                change(t); // in memory only
                return;
            }

            var s = _doc.Sessions.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
            change(s);
            SaveLocked();
        }

        Changed?.Invoke();
    }

    private void MutateFolder(string id, Action<SessionFolder> change)
    {
        lock (_gate)
        {
            var f = _doc.Folders.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
            change(f);
            SaveLocked();
        }

        Changed?.Invoke();
    }

    private string UniqueName(string name, string? folderId)
    {
        var candidate = name;
        for (var n = 2; _doc.Sessions.Any(s => s.FolderId == folderId && s.Name == candidate); n++)
        {
            candidate = $"{name} {n}";
        }

        return candidate;
    }

    private void SaveLocked() => AtomicFile.WriteAllText(_path, JsonSerializer.Serialize(_doc, CoreJson.Default.ProfileDocument));

    private static void Validate(SessionProfile p)
    {
        RequireName(p.Name);
        if (string.IsNullOrWhiteSpace(p.Host))
        {
            throw new ArgumentException("Host is required.");
        }

        if (p.Port is < 1 or > 65535)
        {
            throw new ArgumentException("Port must be between 1 and 65535.");
        }

        if (p.JumpSessionId == p.Id || p.Bridges.Any(b => b.SessionId == p.Id))
        {
            throw new ArgumentException("A session cannot be its own SSH bridge.");
        }

        foreach (var b in p.Bridges)
        {
            if (b.SessionId is null && string.IsNullOrWhiteSpace(b.Host))
            {
                throw new ArgumentException("Each SSH bridge needs a saved session or a host.");
            }

            if (b.Port is < 1 or > 65535)
            {
                throw new ArgumentException("Bridge port must be between 1 and 65535.");
            }

            b.Host = b.Host.Trim();
            b.Username = b.Username.Trim();
        }

        p.Host = p.Host.Trim();
        p.Username = p.Username.Trim();
    }

    private static string RequireName(string name) =>
        string.IsNullOrWhiteSpace(name) ? throw new ArgumentException("Name is required.") : name.Trim();

    private static ProfileDocument Clone(ProfileDocument d) =>
        JsonSerializer.Deserialize(JsonSerializer.SerializeToUtf8Bytes(d, CoreJson.Default.ProfileDocument), CoreJson.Default.ProfileDocument)!;

    private static SessionProfile Clone(SessionProfile p) =>
        JsonSerializer.Deserialize(JsonSerializer.SerializeToUtf8Bytes(p, CoreJson.Default.SessionProfile), CoreJson.Default.SessionProfile)!;

    private static SessionFolder Clone(SessionFolder f) => new() { Id = f.Id, Name = f.Name, ParentId = f.ParentId, SpaceId = f.SpaceId, Expanded = f.Expanded, SortOrder = f.SortOrder };

    /// <summary>Case-insensitive, with numbers compared by value: "web-2" before "web-10".</summary>
    internal static int NaturalCompare(string? a, string? b)
    {
        a ??= "";
        b ??= "";
        int i = 0, j = 0;
        while (i < a.Length && j < b.Length)
        {
            if (char.IsAsciiDigit(a[i]) && char.IsAsciiDigit(b[j]))
            {
                int si = i, sj = j;
                while (i < a.Length && char.IsAsciiDigit(a[i])) i++;
                while (j < b.Length && char.IsAsciiDigit(b[j])) j++;
                var na = a[si..i].TrimStart('0');
                var nb = b[sj..j].TrimStart('0');
                var c = na.Length != nb.Length ? na.Length.CompareTo(nb.Length) : string.CompareOrdinal(na, nb);
                if (c != 0) return c;
            }
            else
            {
                var c = char.ToLowerInvariant(a[i]).CompareTo(char.ToLowerInvariant(b[j]));
                if (c != 0) return c;
                i++;
                j++;
            }
        }

        return (a.Length - i).CompareTo(b.Length - j);
    }

    private int NextOrderLocked(string? parentId, string? spaceId) =>
        1 + Math.Max(
            _doc.Sessions.Where(s => s.FolderId == parentId && (parentId is not null || s.SpaceId == spaceId)).Select(s => s.SortOrder).DefaultIfEmpty(0).Max(),
            _doc.Folders.Where(f => f.ParentId == parentId && (parentId is not null || f.SpaceId == spaceId)).Select(f => f.SortOrder).DefaultIfEmpty(0).Max());

    /// <summary>
    /// Places items (in the given order) as the children of <paramref name="parentId"/> (or the top
    /// level of <paramref name="spaceId"/>), moving them there if needed. This is what a drag and
    /// drop in "your own order" mode does: the UI sends the container's new complete order.
    /// Keys are "s:&lt;sessionId&gt;" or "f:&lt;folderId&gt;".
    /// </summary>
    public void Arrange(string? parentId, string? spaceId, IReadOnlyList<string> orderedKeys)
    {
        lock (_gate)
        {
            if (parentId is not null)
            {
                spaceId = (_doc.Folders.FirstOrDefault(f => f.Id == parentId) ?? throw new KeyNotFoundException(parentId)).SpaceId;
            }
            else if (spaceId is not null && _doc.Spaces.All(sp => sp.Id != spaceId))
            {
                throw new KeyNotFoundException(spaceId);
            }

            for (var i = 0; i < orderedKeys.Count; i++)
            {
                var key = orderedKeys[i];
                var id = key[2..];
                if (key.StartsWith("s:", StringComparison.Ordinal))
                {
                    var s = _doc.Sessions.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
                    s.FolderId = parentId;
                    s.SpaceId = spaceId;
                    s.SortOrder = i + 1;
                }
                else
                {
                    var f = _doc.Folders.FirstOrDefault(x => x.Id == id) ?? throw new KeyNotFoundException(id);
                    for (var p = parentId; p is not null; p = _doc.Folders.FirstOrDefault(x => x.Id == p)?.ParentId)
                    {
                        if (p == f.Id)
                        {
                            throw new InvalidOperationException("A folder cannot be moved into itself.");
                        }
                    }

                    f.ParentId = parentId;
                    f.SortOrder = i + 1;
                    ApplySpaceLocked(f.Id, spaceId);
                }
            }

            SaveLocked();
        }

        Changed?.Invoke();
    }

    /// <summary>Resets the custom order to alphabetical (folders first), in every folder.</summary>
    public void SortAlphabetically()
    {
        lock (_gate)
        {
            var cmp = Comparer<string>.Create(NaturalCompare);
            foreach (var group in _doc.Folders.GroupBy(f => (f.ParentId, f.ParentId is null ? f.SpaceId : null)))
            {
                var i = 0;
                foreach (var f in group.OrderBy(f => f.Name, cmp))
                {
                    f.SortOrder = ++i;
                }
            }

            foreach (var group in _doc.Sessions.GroupBy(s => (s.FolderId, s.FolderId is null ? s.SpaceId : null)))
            {
                var i = 0;
                foreach (var s in group.OrderBy(s => s.Name, cmp))
                {
                    s.SortOrder = ++i;
                }
            }

            SaveLocked();
        }

        Changed?.Invoke();
    }
}
