using Tatl.Core;

namespace Tatl.Adapters.Tests;

public class DiskArtifactStoreTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-store-" + Guid.NewGuid().ToString("N"));
    private readonly TenantId tenant = new("github", "1");

    public void Dispose()
    {
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    [Fact]
    public async Task DeletePrefix_deletes_only_matching_names_of_that_recording()
    {
        var store = new DiskArtifactStore(root);
        var (id, other) = (Guid.NewGuid(), Guid.NewGuid());
        foreach (var name in new[] { "clip.corrections.1.wav", "clip.speakers.1.wav", "audio.wav" })
            await store.Write(tenant, id, name, new MemoryStream([1]), default);
        await store.Write(tenant, other, "clip.corrections.1.wav", new MemoryStream([1]), default);

        await store.DeletePrefix(tenant, id, "clip.corrections.", default);

        Assert.Null(await store.OpenRead(tenant, id, "clip.corrections.1.wav", default));
        Assert.NotNull(await store.OpenRead(tenant, id, "clip.speakers.1.wav", default));
        Assert.NotNull(await store.OpenRead(tenant, id, "audio.wav", default));
        Assert.NotNull(await store.OpenRead(tenant, other, "clip.corrections.1.wav", default));
        await store.DeletePrefix(tenant, Guid.NewGuid(), "clip.corrections.", default); // no folder: no error
    }

    [Fact]
    public async Task Write_then_read_back_per_tenant()
    {
        var store = new DiskArtifactStore(root);
        var id = Guid.NewGuid();
        await store.Write(tenant, id, "original.m4a", new MemoryStream([1, 2, 3]), default);

        await using var read = (await store.OpenRead(tenant, id, "original.m4a", default))!;
        Assert.Equal(3, read.Length);
        Assert.Null(await store.OpenRead(new TenantId("github", "2"), id, "original.m4a", default));
        Assert.StartsWith(Path.Combine(Path.GetFullPath(root), "github", "1"), store.LocalPath(tenant, id, "original.m4a"));
    }

    [Theory]
    [InlineData("../x")]
    [InlineData("a/b")]
    [InlineData("a\\b")]
    [InlineData("..")]
    [InlineData("")]
    public async Task Bad_names_throw(string name)
    {
        var store = new DiskArtifactStore(root);
        await Assert.ThrowsAsync<ArgumentException>(() => store.Write(tenant, Guid.NewGuid(), name, new MemoryStream(), default));
    }

    [Fact]
    public async Task Cancelled_write_leaves_no_file_under_the_final_name()
    {
        var store = new DiskArtifactStore(root);
        var id = Guid.NewGuid();
        using var cts = new CancellationTokenSource();
        await Assert.ThrowsAnyAsync<Exception>(() => store.Write(tenant, id, "original.m4a", new FailingStream(cts), cts.Token));

        Assert.False(File.Exists(store.LocalPath(tenant, id, "original.m4a")));
        Assert.Empty(Directory.GetFiles(Path.GetDirectoryName(store.LocalPath(tenant, id, "x"))!));
    }

    private sealed class FailingStream(CancellationTokenSource cts) : MemoryStream
    {
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            cts.Cancel();
            ct.ThrowIfCancellationRequested();
            return ValueTask.FromResult(0);
        }
    }
}
