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

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Removals_of_one_folder_that_meet_all_succeed(bool wholeTenant)
    {
        var store = new DiskArtifactStore(root);
        for (var round = 0; round < 100; round++)
        {
            var id = Guid.NewGuid();
            for (var i = 0; i < 20; i++) await store.Write(tenant, id, $"{i}.wav", new MemoryStream([1]), default);
            using var start = new Barrier(4);

            await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Factory.StartNew(() =>
            {
                start.SignalAndWait();
                return wholeTenant ? store.DeleteTenant(tenant, default) : store.DeleteAll(tenant, id, default);
            }, TaskCreationOptions.LongRunning).Unwrap()));

            Assert.Empty(await store.List(tenant, id, default));
        }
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

    [Fact]
    public async Task List_gives_names_and_sizes_of_one_recording_of_one_person()
    {
        var store = new DiskArtifactStore(root);
        var (id, other) = (Guid.NewGuid(), Guid.NewGuid());
        await store.Write(tenant, id, "original.m4a", new MemoryStream([1, 2, 3]), default);
        await store.Write(tenant, id, "audio.wav", new MemoryStream([1]), default);
        await store.Write(tenant, other, "output.md", new MemoryStream([1]), default);
        await store.Write(new TenantId("github", "2"), id, "answers.json", new MemoryStream([1]), default);

        Assert.Equal([new ArtifactFile("audio.wav", 1), new ArtifactFile("original.m4a", 3)], await store.List(tenant, id, default));
        Assert.Empty(await store.List(tenant, Guid.NewGuid(), default));
        Assert.Empty(await store.List(new TenantId("github", "3"), id, default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.List(new TenantId("github", ".."), id, default));
    }

    [Fact]
    public async Task List_leaves_out_a_link_to_a_file_of_another_person()
    {
        if (OperatingSystem.IsWindows()) return;
        var store = new DiskArtifactStore(root);
        var (id, other) = (Guid.NewGuid(), new TenantId("github", "2"));
        await store.Write(other, id, "output.md", new MemoryStream([1]), default);
        await store.Write(tenant, id, "audio.wav", new MemoryStream([1]), default);
        File.CreateSymbolicLink(store.LocalPath(tenant, id, "output.md"), store.LocalPath(other, id, "output.md"));
        File.CreateSymbolicLink(store.LocalPath(tenant, id, "answers.json"), Path.Combine(root, "gone"));

        Assert.Equal(["audio.wav"], (await store.List(tenant, id, default)).Select(f => f.Name));
    }

    [Fact]
    public async Task List_does_not_fail_while_files_come_and_go()
    {
        var store = new DiskArtifactStore(root);
        var id = Guid.NewGuid();
        await store.Write(tenant, id, "audio.wav", new MemoryStream([1]), default);
        using var stop = new CancellationTokenSource();
        var churn = Task.Run(async () =>
        {
            while (!stop.IsCancellationRequested)
            {
                await store.Write(tenant, id, "output.md", new MemoryStream([1]), default);
                File.Delete(store.LocalPath(tenant, id, "output.md"));
            }
        });

        for (var i = 0; i < 500; i++) Assert.Contains(new ArtifactFile("audio.wav", 1), await store.List(tenant, id, default));
        await stop.CancelAsync();
        await churn;
    }

    [Fact]
    public async Task List_of_a_folder_without_permission_fails_and_does_not_look_empty()
    {
        if (OperatingSystem.IsWindows() || Environment.UserName == "root") return;
        var store = new DiskArtifactStore(root);
        var id = Guid.NewGuid();
        await store.Write(tenant, id, "audio.wav", new MemoryStream([1]), default);
        var folder = Path.GetDirectoryName(store.LocalPath(tenant, id, "audio.wav"))!;
        File.SetUnixFileMode(folder, UnixFileMode.None);
        try
        {
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => store.List(tenant, id, default));
        }
        finally
        {
            File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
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
