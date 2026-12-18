using RickSSH.Core.Sftp;
using Xunit;

namespace RickSSH.Core.Tests;

public class LocalTreeTests
{
    [Fact]
    public void Walk_GivesEachFolderBeforeItsContents_WithForwardSlashNames()
    {
        var root = Path.Combine(Path.GetTempPath(), "rickssh-walk-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "proj", "src", "deep"));
            Directory.CreateDirectory(Path.Combine(root, "proj", "empty"));
            File.WriteAllText(Path.Combine(root, "proj", "a.txt"), "aa");
            File.WriteAllText(Path.Combine(root, "proj", "src", "deep", "b.txt"), "bbb");
            File.WriteAllText(Path.Combine(root, "single.txt"), "s");

            var items = LocalTree.Walk([Path.Combine(root, "proj") + Path.DirectorySeparatorChar, Path.Combine(root, "single.txt")]).ToList();
            var names = items.Select(i => i.Relative).ToList();

            Assert.Equal(
                new[] { "proj", "proj/a.txt", "proj/empty", "proj/src", "proj/src/deep", "proj/src/deep/b.txt", "single.txt" },
                names.Order(StringComparer.Ordinal).ToArray());
            Assert.True(names.IndexOf("proj") < names.IndexOf("proj/a.txt"));
            Assert.True(names.IndexOf("proj/src") < names.IndexOf("proj/src/deep"));
            Assert.True(names.IndexOf("proj/src/deep") < names.IndexOf("proj/src/deep/b.txt"));
            Assert.Contains(items, i => i.Relative == "proj/empty" && i.IsDirectory);
            Assert.Equal(3, items.Single(i => i.Relative == "proj/src/deep/b.txt").Size);
            Assert.Equal("single.txt", names[^1]);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public void Walk_SendsRelativeLinksAsLinks_EvenBrokenOnes()
    {
        var root = Path.Combine(Path.GetTempPath(), "rickssh-links-" + Guid.NewGuid().ToString("N"));
        try
        {
            Directory.CreateDirectory(Path.Combine(root, "proj", "pkg"));
            Directory.CreateDirectory(Path.Combine(root, "proj", "bin"));
            File.WriteAllText(Path.Combine(root, "proj", "pkg", "cli.js"), "x");
            try
            {
                File.CreateSymbolicLink(Path.Combine(root, "proj", "bin", "cli"), Path.Combine("..", "pkg", "cli.js"));
                File.CreateSymbolicLink(Path.Combine(root, "proj", "bin", "broken"), Path.Combine("..", "missing.js"));
                Directory.CreateSymbolicLink(Path.Combine(root, "proj", "bin", "pkgdir"), Path.Combine("..", "pkg"));
            }
            catch (Exception ex) when (ex is UnauthorizedAccessException or IOException)
            {
                return; // Windows without Developer Mode can't make links: nothing to test here
            }

            var items = LocalTree.Walk([Path.Combine(root, "proj")]).ToDictionary(i => i.Relative);

            Assert.Equal("../pkg/cli.js", items["proj/bin/cli"].Link);
            Assert.Equal("../missing.js", items["proj/bin/broken"].Link);
            Assert.Equal("../pkg", items["proj/bin/pkgdir"].Link);
            Assert.False(items["proj/bin/pkgdir"].IsDirectory);
            Assert.Null(items["proj/pkg/cli.js"].Link);
            Assert.DoesNotContain("proj/bin/pkgdir/cli.js", items.Keys); // a link to a folder is not followed
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Theory]
    [InlineData(@"\\wsl.localhost\Ubuntu-24.04\home\me\proj", "Ubuntu-24.04", "/home/me/proj")]
    [InlineData(@"\\wsl$\Ubuntu\tmp", "Ubuntu", "/tmp")]
    [InlineData(@"\\WSL.LOCALHOST\Debian", "Debian", "/")]
    public void WslPaths_AreSplitIntoDistroAndLinuxPath(string path, string distro, string linux)
    {
        Assert.Equal((distro, linux), WslLinks.Split(path));
    }

    [Theory]
    [InlineData(@"C:\Users\me\proj")]
    [InlineData(@"\\server\share\x")]
    [InlineData("/home/me")]
    public void OtherPaths_AreNotWsl(string path)
    {
        Assert.Null(WslLinks.Split(path));
    }
}
