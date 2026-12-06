using RickSSH.Core.Profiles;

namespace RickSSH.Core.Tests;

public class ProfileStoreTests
{
    [Fact]
    public void Sessions_and_folders_persist_across_reload()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        var prod = store.AddFolder("Production", null);
        var web = store.AddFolder("Web", prod.Id);
        var s = store.Upsert(new SessionProfile { Name = "web-1", Host = " 10.0.0.5 ", Username = "root", FolderId = web.Id });

        var reloaded = ProfileStore.Load(dir.File("s.json")).Snapshot();
        Assert.Equal(2, reloaded.Folders.Count);
        var r = Assert.Single(reloaded.Sessions);
        Assert.Equal("10.0.0.5", r.Host); // trimmed
        Assert.Equal(web.Id, r.FolderId);
        Assert.Equal(s.Id, r.Id);
    }

    [Fact]
    public void Quick_connect_sessions_are_not_listed_or_saved_until_you_keep_them()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        var q = store.AddTransient(new SessionProfile { Name = "root@10.0.0.5", Host = "10.0.0.5", Username = "root" });
        store.Touch(q.Id); // connecting touches it: in memory only

        Assert.NotNull(store.Get(q.Id));
        Assert.True(store.IsTransient(q.Id));
        Assert.Empty(store.Snapshot().Sessions);
        Assert.Empty(ProfileStore.Load(dir.File("s.json")).Snapshot().Sessions);

        store.Upsert(store.Get(q.Id)!); // "Save as session"
        Assert.False(store.IsTransient(q.Id));
        Assert.Equal(q.Id, Assert.Single(ProfileStore.Load(dir.File("s.json")).Snapshot().Sessions).Id);
    }

    [Fact]
    public void Duplicate_gets_new_id_and_unique_name()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        var s = store.Upsert(new SessionProfile { Name = "db", Host = "db.local", Tunnels = { new TunnelSpec { BindPort = 5432, DestHost = "localhost", DestPort = 5432 } } });

        var c1 = store.Duplicate(s.Id);
        var c2 = store.Duplicate(s.Id);

        Assert.NotEqual(s.Id, c1.Id);
        Assert.Equal("db (copy)", c1.Name);
        Assert.Equal("db (copy) 2", c2.Name);
        Assert.NotEqual(s.Tunnels[0].Id, c1.Tunnels[0].Id);
        Assert.Equal(3, store.Snapshot().Sessions.Count);
    }

    [Fact]
    public void Deleting_a_folder_removes_subfolders_and_their_sessions_and_clears_jump_refs()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        var a = store.AddFolder("A", null);
        var b = store.AddFolder("B", a.Id);
        var inB = store.Upsert(new SessionProfile { Name = "gw", Host = "gw", FolderId = b.Id });
        var outside = store.Upsert(new SessionProfile { Name = "x", Host = "x", JumpSessionId = inB.Id });

        var deleted = store.DeleteFolder(a.Id);

        Assert.Equal([inB.Id], deleted);
        var doc = store.Snapshot();
        Assert.Empty(doc.Folders);
        Assert.Null(Assert.Single(doc.Sessions).JumpSessionId);
        Assert.Equal(outside.Id, doc.Sessions[0].Id);
    }

    [Fact]
    public void A_folder_cannot_move_into_its_own_subtree()
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        var a = store.AddFolder("A", null);
        var b = store.AddFolder("B", a.Id);

        Assert.Throws<InvalidOperationException>(() => store.MoveFolder(a.Id, b.Id));
        store.MoveFolder(b.Id, null);
        Assert.Null(store.Snapshot().Folders.Single(f => f.Id == b.Id).ParentId);
    }

    [Theory]
    [InlineData("", 22)]
    [InlineData("host", 0)]
    [InlineData("host", 70000)]
    public void Invalid_sessions_are_rejected(string host, int port)
    {
        using var dir = new TempDir();
        var store = ProfileStore.Load(dir.File("s.json"));
        Assert.Throws<ArgumentException>(() => store.Upsert(new SessionProfile { Name = "n", Host = host, Port = port }));
    }

    [Fact]
    public void Corrupt_file_is_kept_aside_and_store_starts_empty()
    {
        using var dir = new TempDir();
        File.WriteAllText(dir.File("s.json"), "{ not json");
        var store = ProfileStore.Load(dir.File("s.json"));
        Assert.Empty(store.Snapshot().Sessions);
        Assert.Single(Directory.GetFiles(dir.Path, "s.json.corrupt-*"));
    }
}
