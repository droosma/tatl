namespace Tatl.Host.Tests;

public sealed class DefaultDataRootTests
{
    [Fact]
    public void Remove_deletes_the_folder_and_does_not_throw_when_it_cannot()
    {
        var root = Directory.CreateTempSubdirectory("tatl-test-remove-").FullName;
        File.WriteAllText(Path.Combine(root, "file"), "x");

        DefaultDataRoot.Remove(root);

        Assert.False(Directory.Exists(root));
        Assert.Null(Record.Exception(() => DefaultDataRoot.Remove(root)));
    }
}
