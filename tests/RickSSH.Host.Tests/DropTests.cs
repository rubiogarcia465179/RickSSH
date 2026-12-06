using RickSSH.Host;

namespace RickSSH.Host.Tests;

public class DropTests
{
    [Theory]
    [InlineData("https://example.com/img/photo%20one.jpg?w=2", null, "image/jpeg", "photo one.jpg")]
    [InlineData("https://example.com/render", null, "image/png", "render.png")]
    [InlineData("https://example.com/x", "\"cat.webp\"", "image/webp", "cat.webp")]
    [InlineData("https://example.com/y", "../../evil.sh", "image/png", ".._.._evil.sh")]
    public void Downloaded_images_get_safe_names_with_an_extension(string url, string? disposition, string type, string expected) =>
        Assert.Equal(expected, BridgeCore.DroppedFileName(new Uri(url), disposition, type));

    [Fact]
    public void Nameless_images_are_named_by_date() =>
        Assert.StartsWith("image-", BridgeCore.DroppedFileName(new Uri("https://example.com/"), null, "image/gif"));
}
