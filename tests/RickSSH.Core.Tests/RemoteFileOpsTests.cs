using RickSSH.Core.Sftp;

namespace RickSSH.Core.Tests;

public class RemoteFileOpsTests
{
    [Theory]
    [InlineData("report.txt", false, 1, "report (copy).txt")]
    [InlineData("report.txt", false, 2, "report (copy 2).txt")]
    [InlineData("archive.tar.gz", false, 1, "archive.tar (copy).gz")]
    [InlineData(".bashrc", false, 1, ".bashrc (copy)")]
    [InlineData("Makefile", false, 1, "Makefile (copy)")]
    [InlineData("v1.2", true, 1, "v1.2 (copy)")]
    public void Copy_names_keep_the_extension(string name, bool dir, int n, string expected) =>
        Assert.Equal(expected, RemoteFileOps.CopyName(name, dir, n));

    [Fact]
    public void Free_name_skips_taken_copies()
    {
        var taken = new HashSet<string> { "a.txt", "a (copy).txt" };
        Assert.Equal("a (copy 2).txt", RemoteFileOps.FreeName("a.txt", false, taken.Contains));
        Assert.Equal("b.txt", RemoteFileOps.FreeName("b.txt", false, taken.Contains));
    }

    [Theory]
    [InlineData("/home/u/src", "/home/u/src", true)]
    [InlineData("/home/u/src", "/home/u/src/lib", true)]
    [InlineData("/home/u/src", "/home/u/src2", false)]
    [InlineData("/home/u/src/", "/home/u", false)]
    [InlineData("/", "/tmp", true)]
    public void Inside_means_the_folder_or_below(string path, string dir, bool inside) =>
        Assert.Equal(inside, RemoteFileOps.IsInside(path, dir));
}
