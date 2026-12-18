using RickSSH.Core.Sftp;
using Xunit;

namespace RickSSH.Core.Tests;

public class RemoteFsTests
{
    [Fact]
    public void ParseList_reads_stat_lines_folders_first_and_links_to_folders_as_folders()
    {
        var output = string.Join('\n',
            "/var/home/root",
            "-rw-r--r--/120/1766000000/notes.txt",
            "drwxr-xr-x/4096/1766000000/configs",
            "lrwxrwxrwx/8/1766000000/logs",
            "lrwxrwxrwx/9/1766000000/a-file-link",
            "-rw-------/5/1766000000/.profile",
            "-rw-r--r--/7/1766000000/odd name with spaces",
            "::rickssh-dir-links::",
            "logs",
            "");

        var (path, entries) = RemoteFs.ParseList(output)!.Value;

        Assert.Equal("/var/home/root", path);
        Assert.Equal(["configs", "logs", ".profile", "a-file-link", "notes.txt", "odd name with spaces"], entries.Select(e => e.Name).ToArray());
        Assert.True(entries.Single(e => e.Name == "logs") is { IsDirectory: true, IsLink: true });
        Assert.True(entries.Single(e => e.Name == "a-file-link") is { IsDirectory: false, IsLink: true });
        Assert.Equal("/var/home/root/notes.txt", entries.Single(e => e.Name == "notes.txt").Path);
        Assert.Equal(120, entries.Single(e => e.Name == "notes.txt").Size);
        Assert.Equal("drwxr-xr-x", entries.Single(e => e.Name == "configs").Permissions);
    }

    [Fact]
    public void ParseList_returns_null_when_the_folder_could_not_be_opened()
    {
        Assert.Null(RemoteFs.ParseList(""));
        Assert.Null(RemoteFs.ParseList("sh: cd: can't cd to /nope\n"));
    }

    [Fact]
    public void ListCommand_quotes_the_path_and_uses_home_for_tilde()
    {
        Assert.StartsWith("cd -- '/tmp/it''s'".Replace("''", "'\\''"), RemoteFs.ListCommand("/tmp/it's"));
        Assert.StartsWith("cd || exit 3;", RemoteFs.ListCommand("~"));
    }

    [Fact]
    public void Tar_entries_never_leave_the_download_folder()
    {
        var root = Path.GetFullPath(Path.Combine(Path.GetTempPath(), "rickssh-dl"));
        Assert.Equal(Path.Combine(root, "configs", "a.conf"), TransferManager.LocalPathFor(root, "./configs/a.conf"));
        Assert.Null(TransferManager.LocalPathFor(root, "../evil"));
        Assert.Null(TransferManager.LocalPathFor(root, "./a/../../evil"));
        Assert.Null(TransferManager.LocalPathFor(root, "./"));
    }
}
