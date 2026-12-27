using RickSSH.Core.Profiles;
using RickSSH.Core.Security;
using RickSSH.Core.Sync;

namespace RickSSH.Core.Tests;

public class SyncTests
{
    private const string Pass = "correct horse battery";

    /// <summary>One computer: its own store, vault and sync state.</summary>
    private sealed class Computer : IDisposable
    {
        private readonly TempDir _dir = new();
        public readonly ProfileStore Store;
        public readonly CredentialVault Vault;
        public readonly SessionSync Sync;

        public Computer()
        {
            Store = ProfileStore.Load(_dir.File("sessions.json"));
            Vault = new CredentialVault(_dir.File("vault.bin"), new XorProtector());
            Sync = new SessionSync(_dir.File("sync.json"), Store, Vault); // not started: the tests decide when
        }

        public SessionProfile Add(string name, string? password = null)
        {
            var p = Store.Upsert(new SessionProfile { Name = name, Host = name + ".example" });
            Vault.Set(SecretKeys.Password(p.Id), password);
            return p;
        }

        public string[] Names => Store.Snapshot().Sessions.Select(s => s.Name).Order().ToArray();

        public void Dispose()
        {
            Sync.Dispose();
            _dir.Dispose();
        }
    }

    [Fact]
    public async Task Edits_on_two_computers_are_both_kept_and_deletions_travel()
    {
        using var shared = new TempDir();
        using Computer a = new(), b = new();
        var web = a.Add("web");
        var db = a.Add("db");
        await a.Sync.EnableAsync(shared.Path, Pass, false);
        await b.Sync.EnableAsync(shared.Path, Pass, false);
        Assert.Equal(["db", "web"], b.Names);
        Assert.Equal(4, b.Store.Snapshot().Spaces.Count); // "Work", "Home"... once, not twice

        a.Store.RenameSession(web.Id, "web-a");
        b.Store.RenameSession(db.Id, "db-b");
        await a.Sync.SyncNowAsync();
        await b.Sync.SyncNowAsync();
        await a.Sync.SyncNowAsync();
        Assert.Equal(["db-b", "web-a"], a.Names);
        Assert.Equal(a.Names, b.Names);

        b.Store.DeleteSession(web.Id);
        await b.Sync.SyncNowAsync();
        await a.Sync.SyncNowAsync();
        Assert.Equal(["db-b"], a.Names);
    }

    [Fact]
    public async Task Passwords_travel_only_when_asked_and_stay_safe_from_computers_that_leave_them_out()
    {
        using var shared = new TempDir();
        using Computer a = new(), b = new(), c = new();
        var p = a.Add("web", "s3cret-pw");
        await a.Sync.EnableAsync(shared.Path, Pass, true);
        Assert.DoesNotContain("s3cret", File.ReadAllText(shared.File(SessionSync.FileName)));

        await b.Sync.EnableAsync(shared.Path, Pass, false);
        Assert.False(b.Vault.Has(SecretKeys.Password(p.Id)));
        b.Store.RenameSession(p.Id, "web2");
        await b.Sync.SyncNowAsync();

        await c.Sync.EnableAsync(shared.Path, Pass, true);
        await a.Sync.SyncNowAsync();
        Assert.Equal("s3cret-pw", c.Vault.Get(SecretKeys.Password(p.Id)));
        Assert.True(c.Store.Get(p.Id)!.HasSavedPassword);
        Assert.Equal("s3cret-pw", a.Vault.Get(SecretKeys.Password(p.Id)));

        // Deleting the session on the computer without passwords also removes the password from the others.
        b.Store.DeleteSession(p.Id);
        await b.Sync.SyncNowAsync();
        await c.Sync.SyncNowAsync();
        Assert.Empty(c.Names);
        Assert.False(c.Vault.Has(SecretKeys.Password(p.Id)));
    }

    [Fact]
    public async Task A_wrong_passphrase_changes_nothing()
    {
        using var shared = new TempDir();
        using Computer a = new(), b = new();
        a.Add("web");
        b.Add("mine");
        await a.Sync.EnableAsync(shared.Path, Pass, false);
        var before = File.ReadAllText(shared.File(SessionSync.FileName));
        await Assert.ThrowsAsync<InvalidOperationException>(() => b.Sync.EnableAsync(shared.Path, "not the passphrase", false));
        Assert.False(b.Sync.Status.Enabled);
        Assert.Equal(["mine"], b.Names);
        Assert.Equal(before, File.ReadAllText(shared.File(SessionSync.FileName)));
    }

    [Fact]
    public async Task An_older_copy_of_the_file_coming_back_loses_nothing()
    {
        using var shared = new TempDir();
        using var a = new Computer();
        a.Add("web");
        await a.Sync.EnableAsync(shared.Path, Pass, false);
        var old = File.ReadAllText(shared.File(SessionSync.FileName));
        var db = a.Add("db");
        await a.Sync.SyncNowAsync();
        File.WriteAllText(shared.File(SessionSync.FileName), old);
        await a.Sync.SyncNowAsync();
        Assert.Equal(["db", "web"], a.Names);

        using var b = new Computer();
        await b.Sync.EnableAsync(shared.Path, Pass, false);
        Assert.NotNull(b.Store.Get(db.Id));
    }

    [Fact]
    public async Task Sessions_both_computers_already_had_are_matched_not_doubled()
    {
        using var shared = new TempDir();
        using Computer a = new(), b = new();
        var mine = a.Add("web");
        var theirs = b.Add("web", "pw");
        await a.Sync.EnableAsync(shared.Path, Pass, false);
        await b.Sync.EnableAsync(shared.Path, Pass, false);
        Assert.Equal(["web"], b.Names);
        Assert.Equal("pw", b.Vault.Get(SecretKeys.Password(mine.Id)));
        Assert.False(b.Vault.Has(SecretKeys.Password(theirs.Id)));
    }

    [Fact]
    public async Task Nothing_new_leaves_the_file_alone_and_changes_that_dont_fit_are_repaired()
    {
        using var shared = new TempDir();
        using Computer a = new(), b = new();
        var x = a.Store.AddFolder("x", null);
        var y = a.Store.AddFolder("y", null);
        var web = a.Add("web");
        await a.Sync.EnableAsync(shared.Path, Pass, false);
        await b.Sync.EnableAsync(shared.Path, Pass, false);
        var before = File.ReadAllText(shared.File(SessionSync.FileName));
        a.Store.Touch(web.Id); // the last connection is each computer's own
        await a.Sync.SyncNowAsync();
        await b.Sync.SyncNowAsync();
        Assert.Equal(before, File.ReadAllText(shared.File(SessionSync.FileName)));

        a.Store.MoveFolder(x.Id, y.Id);
        b.Store.MoveFolder(y.Id, x.Id);
        await a.Sync.SyncNowAsync();
        await b.Sync.SyncNowAsync();
        await a.Sync.SyncNowAsync();
        foreach (var doc in new[] { a.Store.Snapshot(), b.Store.Snapshot() })
        {
            Assert.Contains(doc.Folders, f => f.ParentId is null); // not a loop, which no tree could show
        }
    }
}
