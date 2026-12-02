using RickSSH.Core.Profiles;

namespace RickSSH.Core.Tests;

public class SpaceTests
{
    private static (ProfileStore Store, TempDir Dir) NewStore()
    {
        var dir = new TempDir();
        return (ProfileStore.Load(dir.File("s.json")), dir);
    }

    [Fact]
    public void New_store_starts_with_work_home_local_vpn_tabs()
    {
        var (store, dir) = NewStore();
        using (dir)
        {
            Assert.Equal(["Work", "Home", "Local", "VPN"], store.Snapshot().Spaces.Select(s => s.Name));
        }
    }

    [Fact]
    public void Version_1_file_gets_tabs_and_keeps_its_sessions()
    {
        using var dir = new TempDir();
        File.WriteAllText(dir.File("s.json"), """{"version":1,"folders":[],"sessions":[{"id":"a","name":"a","host":"h"}]}""");
        var doc = ProfileStore.Load(dir.File("s.json")).Snapshot();
        Assert.Equal(4, doc.Spaces.Count);
        Assert.Equal(2, doc.Version);
        Assert.Null(Assert.Single(doc.Sessions).SpaceId);
    }

    [Fact]
    public void Folders_and_sessions_inherit_the_tab_like_a_file_explorer()
    {
        var (store, dir) = NewStore();
        using (dir)
        {
            var work = store.Snapshot().Spaces[0];
            var prod = store.AddFolder("Production", null, work.Id);
            var web = store.AddFolder("Web", prod.Id);           // subfolder inherits
            var s = store.Upsert(new SessionProfile { Name = "web1", Host = "h" });
            store.MoveSession(s.Id, web.Id);                       // drag into folder

            var doc = store.Snapshot();
            Assert.Equal(work.Id, doc.Folders.Single(f => f.Id == web.Id).SpaceId);
            Assert.Equal(work.Id, doc.Sessions.Single().SpaceId);
        }
    }

    [Fact]
    public void Dropping_a_folder_on_another_tab_moves_the_whole_subtree()
    {
        var (store, dir) = NewStore();
        using (dir)
        {
            var spaces = store.Snapshot().Spaces;
            var (work, home) = (spaces[0], spaces[1]);
            var root = store.AddFolder("Servers", null, work.Id);
            var sub = store.AddFolder("DB", root.Id);
            var s = store.Upsert(new SessionProfile { Name = "db", Host = "h", FolderId = sub.Id });

            store.AssignFolderToSpace(sub.Id, home.Id);

            var doc = store.Snapshot();
            var moved = doc.Folders.Single(f => f.Id == sub.Id);
            Assert.Equal(home.Id, moved.SpaceId);
            Assert.Null(moved.ParentId);                           // left the Work folder
            Assert.Equal(home.Id, doc.Sessions.Single(x => x.Id == s.Id).SpaceId);
            Assert.Equal(work.Id, doc.Folders.Single(f => f.Id == root.Id).SpaceId);
        }
    }

    [Fact]
    public void Dropping_a_session_on_another_tab_takes_it_out_of_its_folder()
    {
        var (store, dir) = NewStore();
        using (dir)
        {
            var spaces = store.Snapshot().Spaces;
            var folder = store.AddFolder("Office", null, spaces[0].Id);
            var s = store.Upsert(new SessionProfile { Name = "x", Host = "h", FolderId = folder.Id });

            store.AssignSessionToSpace(s.Id, spaces[3].Id);

            var moved = store.Get(s.Id)!;
            Assert.Equal(spaces[3].Id, moved.SpaceId);
            Assert.Null(moved.FolderId);
        }
    }

    [Fact]
    public void Deleting_a_tab_keeps_its_sessions_and_reorder_works()
    {
        var (store, dir) = NewStore();
        using (dir)
        {
            var vpn = store.Snapshot().Spaces[3];
            var s = store.Upsert(new SessionProfile { Name = "x", Host = "h", SpaceId = vpn.Id });
            store.MoveSpace(vpn.Id, 0);
            Assert.Equal("VPN", store.Snapshot().Spaces[0].Name);

            store.DeleteSpace(vpn.Id);
            Assert.DoesNotContain(store.Snapshot().Spaces, sp => sp.Id == vpn.Id);
            Assert.Null(store.Get(s.Id)!.SpaceId);
        }
    }
}
