using RickSSH.Core.Profiles;
using Xunit;

namespace RickSSH.Core.Tests;

public class BridgeRouteTests
{
    [Fact]
    public void Route_UsesTheListInOrder_ElseTheOlderSingleBridge()
    {
        var p = new SessionProfile { Host = "10.0.0.9", JumpSessionId = "old" };
        Assert.Equal("old", Assert.Single(p.Route()).SessionId);

        p.Bridges = [new BridgeHop { SessionId = "pi" }, new BridgeHop { Host = "192.168.137.1", Username = "admin" }];
        Assert.Equal(["pi", null], p.Route().Select(b => b.SessionId));

        Assert.Empty(new SessionProfile().Route());
    }

    [Fact]
    public void TypedBridgePasswords_LiveUnderTheirSession()
    {
        // Deleting or duplicating the session (vault prefix "id:") then covers its bridges too.
        Assert.StartsWith("abc:", BridgeHop.SecretId("abc", "h1"));
    }

    [Fact]
    public void Store_RejectsBridgeWithoutHost_AndDropsBridgesToDeletedSessions()
    {
        var dir = Directory.CreateTempSubdirectory();
        try
        {
            var store = ProfileStore.Load(Path.Combine(dir.FullName, "sessions.json"));
            var pi = store.Upsert(new SessionProfile { Name = "pi", Host = "192.168.0.10" });
            Assert.Throws<ArgumentException>(() => store.Upsert(new SessionProfile { Name = "r", Host = "10.0.0.1", Bridges = [new BridgeHop()] }));
            Assert.Throws<ArgumentException>(() => store.Upsert(new SessionProfile { Id = "self", Name = "r", Host = "10.0.0.1", Bridges = [new BridgeHop { SessionId = "self" }] }));

            var router = store.Upsert(new SessionProfile { Name = "router", Host = "10.0.0.1", Bridges = [new BridgeHop { SessionId = pi.Id }, new BridgeHop { Host = " 10.0.1.1 ", Username = " admin " }] });
            Assert.Equal("10.0.1.1", router.Bridges[1].Host);

            store.DeleteSession(pi.Id);
            var left = Assert.Single(store.Get(router.Id)!.Bridges);
            Assert.Equal("10.0.1.1", left.Host);
        }
        finally
        {
            dir.Delete(true);
        }
    }
}
