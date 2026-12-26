using System.IO.Compression;
using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

public sealed class ExportZip64Tests
{
    private const long Huge = (1L << 32) + 1024 * 1024;
    private const int Recordings = 22_000;

    private sealed class Zeros(long length) : Stream
    {
        private long left = length;
        public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));
        public override int Read(Span<byte> buffer)
        {
            var n = (int)Math.Min(buffer.Length, left);
            buffer[..n].Clear();
            left -= n;
            return n;
        }
        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default) => new(Read(buffer.Span));
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    private sealed class Sparse : Stream
    {
        private const int Block = 64 * 1024;
        private readonly Dictionary<long, byte[]> blocks = [];
        private long length;
        public override long Position { get; set; }
        public override long Length => length;
        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => true;

        public override void Write(byte[] buffer, int offset, int count)
        {
            var data = buffer.AsSpan(offset, count);
            while (data.Length > 0)
            {
                var at = (int)(Position % Block);
                var n = Math.Min(data.Length, Block - at);
                if (data[..n].IndexOfAnyExcept((byte)0) >= 0)
                {
                    if (!blocks.TryGetValue(Position / Block, out var block)) blocks[Position / Block] = block = new byte[Block];
                    data[..n].CopyTo(block.AsSpan(at));
                }

                data = data[n..];
                Position += n;
                length = Math.Max(length, Position);
            }
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            var at = (int)(Position % Block);
            var n = (int)Math.Max(0, Math.Min(Math.Min(count, Block - at), length - Position));
            if (blocks.TryGetValue(Position / Block, out var block)) block.AsSpan(at, n).CopyTo(buffer.AsSpan(offset));
            else buffer.AsSpan(offset, n).Clear();
            Position += n;
            return n;
        }

        public override long Seek(long offset, SeekOrigin origin) =>
            Position = origin == SeekOrigin.Begin ? offset : origin == SeekOrigin.Current ? Position + offset : length + offset;
        public override void SetLength(long value) => length = value;
        public override void Flush() { }
    }

    private sealed class FakeFiles(Guid huge) : IArtifactStore
    {
        private static readonly ArtifactFile[] Small = [new("output.md", 1), new("transcript.raw.txt", 1)];
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<ArtifactFile>>(id == huge ? [new("audio.wav", Huge)] : Small);
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) =>
            Task.FromResult<Stream?>(new Zeros(id == huge ? Huge : 1));
        public Task Write(TenantId t, Guid id, string name, Stream content, CancellationToken ct) => throw new NotSupportedException();
        public string LocalPath(TenantId t, Guid id, string name) => throw new NotSupportedException();
        public string TempPath(TenantId t, Guid id, string name) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => throw new NotSupportedException();
    }

    private sealed class NoSteps : IStepStore
    {
        public Task<StepRecord?> Get(TenantId tenant, Guid recordingId, string step, CancellationToken ct) => Task.FromResult<StepRecord?>(null);
        public Task Put(TenantId tenant, StepRecord record, CancellationToken ct) => Task.CompletedTask;
    }

    [Fact]
    public async Task More_than_65535_entries_and_more_than_4_GB_give_a_valid_zip()
    {
        var recordings = new MemoryRecordings();
        var huge = Guid.NewGuid();
        var at = DateTimeOffset.UnixEpoch;
        foreach (var id in Enumerable.Range(1, Recordings - 1).Select(_ => Guid.NewGuid()).Prepend(huge))
            recordings.Items[id] = new Recording(id, new TenantId("github", "1"), "a.m4a", "audio/mp4", 1, at, at, "t", [], [], "nl-NL", RecordingState.Done, null);
        var tests = new InMemoryConnectionTests();
        using var host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(s =>
            {
                s.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                s.AddSingleton<IArtifactStore>(new FakeFiles(huge));
                s.AddSingleton<IRecordingJoins>(new InMemoryRecordingJoins((_, _) => true));
                s.AddSingleton<IStepStore>(new NoSteps());
                s.AddSingleton<IOutputTypeRepository>(new TypesApiTests.MemoryTypes());
                s.AddSingleton<IStepSettingsStore>(new InMemoryStepSettingsStore());
                s.AddSingleton<ISpeechConnectionStore>(new SpeechSettingsTests.MemoryStore(tests));
            }));
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync("/.auth/login/github?userId=1");

        using var response = await client.GetAsync("/api/export", HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var file = new Sparse();
        await (await response.Content.ReadAsStreamAsync()).CopyToAsync(file);

        Assert.True(file.Length > uint.MaxValue);
        using var zip = new ZipArchive(file, ZipArchiveMode.Read);
        Assert.Equal(3 + 2 + (Recordings - 1) * 3 + 1, zip.Entries.Count);
        Assert.True(zip.Entries.Count > ushort.MaxValue);
        Assert.Equal(Huge, Assert.Single(zip.Entries, e => e.Name == "audio.wav").Length);
        using var last = zip.Entries[^1].Open();
        Assert.Equal(Recordings, ExportFormat.Read<ExportManifest>(last).Recordings);
    }
}
