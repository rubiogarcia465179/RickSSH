using RickSSH.Core.Profiles;

namespace RickSSH.Core.Tests;

public class QuickTargetTests
{
    [Theory]
    [InlineData("root@10.0.0.5", "root", "10.0.0.5", 22)]
    [InlineData("admin@web-01.example.com:2222", "admin", "web-01.example.com", 2222)]
    [InlineData("myhost", null, "myhost", 22)]
    [InlineData("ssh -p 2200 pi@raspberrypi", "pi", "raspberrypi", 2200)]
    [InlineData("ssh -l bob server", "bob", "server", 22)]
    [InlineData("  carl@[2001:db8::1]:23 ", "carl", "2001:db8::1", 23)]
    public void Reads_what_you_would_type_after_ssh(string text, string? user, string host, int port) =>
        Assert.Equal((user, host, port), QuickTarget.Parse(text));

    [Theory]
    [InlineData("")]
    [InlineData("web 01")]
    [InlineData("ssh -L 8080:localhost:80 host")]
    [InlineData("root@host:99999")]
    [InlineData("user@")]
    public void Anything_else_is_not_a_target(string text) => Assert.Null(QuickTarget.Parse(text));
}
