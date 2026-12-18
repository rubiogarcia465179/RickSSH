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
}
