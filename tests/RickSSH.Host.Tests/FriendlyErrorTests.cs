using System.Net.Sockets;
using Renci.SshNet.Common;
using RickSSH.Host;

namespace RickSSH.Host.Tests;

public class FriendlyErrorTests
{
    [Theory]
    [InlineData(SocketError.ConnectionRefused, "refused")]
    [InlineData(SocketError.TimedOut, "does not answer")]
    [InlineData(SocketError.HostNotFound, "Unknown host name")]
    public void Network_errors_say_what_to_check(SocketError code, string expected) =>
        Assert.Contains(expected, BridgeCore.Friendly(new AggregateException(new SocketException((int)code))));

    [Fact]
    public void A_wrong_password_says_so() =>
        Assert.Equal("Wrong user name or password", BridgeCore.Friendly(new SshAuthenticationException("Permission denied (password).")));
}
