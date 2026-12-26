using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class ClipHandlerTests
{
    private static readonly TenantId Tenant = new("github", "1");
    private const string Response = """{"phrases":[{"offsetMilliseconds":0,"durationMilliseconds":1000,"text":"a"},{"offsetMilliseconds":2000,"durationMilliseconds":1000,"text":"b"},{"offsetMilliseconds":4000,"durationMilliseconds":1000,"text":"c"}]}""";

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public readonly Dictionary<string, byte[]> Files = [];
        public int Writes;
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); Writes++; return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".tmp");
    }

    private static byte[] Wav(int seconds)
    {
        var data = seconds * 32000;
        var m = new MemoryStream();
        var w = new BinaryWriter(m);
        w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(data);
        w.Write(new byte[data]);
        return m.ToArray();
    }

    private static (ClipHandler, Artifacts, Recording) Setup(bool wav = true)
    {
        var store = new Artifacts();
        store.Files[TranscribeStep.ResponseArtifact] = System.Text.Encoding.UTF8.GetBytes(Response);
        if (wav) store.Files[ArtifactNames.Wav] = Wav(6);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "", [], [], "nl-NL", RecordingState.Done, null);
        return (new ClipHandler(store), store, rec);
    }

    private static Task Run(ClipHandler h, Recording r, string key) => h.Handle(new SideRequest(Guid.NewGuid(), Tenant, r.Id, ClipKeys.Kind, key), r, default);

    [Fact]
    public async Task Writes_the_clip_for_a_valid_key()
    {
        var (h, store, rec) = Setup();
        await Run(h, rec, "speakers:3");
        Assert.True(store.Files.ContainsKey("clip.speakers.3.wav"));
    }

    [Fact]
    public async Task An_existing_clip_is_not_written_again()
    {
        var (h, store, rec) = Setup();
        await Run(h, rec, "speakers:2");
        await Run(h, rec, "speakers:2");
        Assert.Equal(1, store.Writes);
    }

    [Theory]
    [InlineData("speakers:0")]
    [InlineData("speakers:4")]
    [InlineData("other:1")]
    [InlineData("speakers")]
    [InlineData("speakers:x")]
    public async Task A_bad_key_or_line_fails(string key)
    {
        var (h, store, rec) = Setup();
        await Assert.ThrowsAsync<PipelineFailure>(() => Run(h, rec, key));
        Assert.Equal(0, store.Writes);
    }

    [Fact]
    public async Task Missing_audio_fails()
    {
        var (h, _, rec) = Setup(wav: false);
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => Run(h, rec, "speakers:1"));
        Assert.Equal(FailureCode.OriginalMissing, e.Code);
    }

    [Fact]
    public async Task Transcript_clips_keep_the_50_newest()
    {
        var root = Path.Combine(Path.GetTempPath(), "tatl-clip-" + Guid.NewGuid().ToString("N"));
        try
        {
            var disk = new Tatl.Adapters.DiskArtifactStore(root);
            var id = Guid.NewGuid();
            await disk.Write(Tenant, id, ArtifactNames.Wav, new MemoryStream(Wav(6)), default);
            await disk.Write(Tenant, id, TranscribeStep.ResponseArtifact, new MemoryStream(System.Text.Encoding.UTF8.GetBytes(Response)), default);
            for (var n = 100; n < 151; n++)
            {
                await disk.Write(Tenant, id, $"clip.transcript.{n}.wav", new MemoryStream([1]), default);
                File.SetLastWriteTimeUtc(disk.LocalPath(Tenant, id, $"clip.transcript.{n}.wav"), DateTime.UtcNow.AddHours(-1000 + n));
            }
            await ClipHandler.Cut(disk, Tenant, id, "transcript", 1, default);
            var left = Directory.GetFiles(Path.GetDirectoryName(disk.LocalPath(Tenant, id, "x"))!, "clip.transcript.*");
            Assert.Equal(50, left.Length);
            Assert.Contains(left, f => f.EndsWith("clip.transcript.1.wav"));
            Assert.DoesNotContain(left, f => f.EndsWith("clip.transcript.100.wav"));
        }
        finally { if (Directory.Exists(root)) Directory.Delete(root, true); }
    }
}
