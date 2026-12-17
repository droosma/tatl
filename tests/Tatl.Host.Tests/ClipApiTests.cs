using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

[Collection("UsageMetrics")]
public class ClipApiTests : IDisposable
{
    private sealed class FakeQueue : ISideRequestQueue
    {
        public readonly List<string> Enqueued = [];
        public SideRequestState? State;
        public Task<bool> Enqueue(TenantId t, Guid r, string kind, string key, CancellationToken ct)
        {
            var k = kind + "/" + key;
            if (Enqueued.Contains(k)) return Task.FromResult(false);
            Enqueued.Add(k);
            return Task.FromResult(true);
        }
        public Task<SideRequest?> Lease(TimeSpan d, CancellationToken ct) => Task.FromResult<SideRequest?>(null);
        public Task Complete(SideRequest r, CancellationToken ct) => Task.CompletedTask;
        public Task Fail(SideRequest r, string reason, CancellationToken ct) => Task.CompletedTask;
        public Task<SideRequestState?> Latest(TenantId t, Guid r, string kind, string key, CancellationToken ct) => Task.FromResult(State);
    }

    private sealed class MemorySteps : IStepStore
    {
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult<StepRecord?>(null);
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) => Task.CompletedTask;
    }

    private static readonly TenantId Owner = new("github", "1");
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly FakeQueue queue = new();
    private readonly Tatl.Adapters.DiskArtifactStore store;
    private readonly WebApplicationFactory<Program> host;

    public ClipApiTests()
    {
        store = new Tatl.Adapters.DiskArtifactStore(root);
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<IStepStore>(new MemorySteps()));
                services.Replace(ServiceDescriptor.Singleton<ISideRequestQueue>(queue));
            }));
    }

    public void Dispose()
    {
        host.Dispose();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private async Task<Recording> Add(RecordingState state, bool audio = true)
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync", [], [], "", state, null);
        recordings.Items[r.Id] = r;
        await Write(r, "speech.response.json", "{}");
        if (audio) await Write(r, "audio.wav", "RIFF");
        return r;
    }

    private Task Write(Recording r, string name, string content) => store.Write(r.Tenant, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);

    private static StringContent Body(string purpose, int line) =>
        new(JsonSerializer.Serialize(new { purpose, line }), Encoding.UTF8, "application/json");

    [Fact]
    public async Task Post_enqueues_once_and_answers_200_when_the_clip_exists()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("speakers", 3))).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("speakers", 3))).StatusCode);
        Assert.Equal(["clip/speakers:3"], queue.Enqueued);
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).PostAsync($"/api/recordings/{r.Id}/clips", Body("speakers", 3))).StatusCode);
        Assert.Single(queue.Enqueued);
        await Write(r, "clip.speakers.3.wav", "RIFF");
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("speakers", 3))).StatusCode);
    }

    [Fact]
    public async Task Post_rejects_bad_input_missing_audio_and_speakers_outside_AwaitingSpeakers()
    {
        var client = await SignedIn("1");
        var r = await Add(RecordingState.Done);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("nope", 1))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("corrections", 0))).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("speakers", 1))).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("corrections", 1))).StatusCode);
        var noAudio = await Add(RecordingState.Done, audio: false);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{noAudio.Id}/clips", Body("corrections", 1))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsync($"/api/recordings/{Guid.NewGuid()}/clips", Body("corrections", 1))).StatusCode);
    }

    [Fact]
    public async Task Transcript_clip_is_served_in_Done_and_hidden_from_another_tenant()
    {
        var r = await Add(RecordingState.Done);
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/clips", Body("transcript", 2))).StatusCode);
        Assert.Equal(["clip/transcript:2"], queue.Enqueued);
        await Write(r, "clip.transcript.2.wav", "RIFF");
        var got = await client.GetAsync($"/api/recordings/{r.Id}/clips/transcript/2");
        Assert.Equal(HttpStatusCode.OK, got.StatusCode);
        Assert.Equal("audio/wav", got.Content.Headers.ContentType?.MediaType);
        Assert.Contains("no-store", got.Headers.CacheControl?.ToString());
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).GetAsync($"/api/recordings/{r.Id}/clips/transcript/2")).StatusCode);
        var noAudio = await Add(RecordingState.Done, audio: false);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{noAudio.Id}/clips", Body("transcript", 1))).StatusCode);
    }

    [Fact]
    public async Task Get_returns_the_clip_or_the_request_status()
    {
        var r = await Add(RecordingState.Done);
        var client = await SignedIn("1");
        var url = $"/api/recordings/{r.Id}/clips/corrections/2";
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(url)).StatusCode);
        queue.State = new(SideRequestStatus.Leased, null);
        Assert.Equal(HttpStatusCode.Accepted, (await client.GetAsync(url)).StatusCode);
        queue.State = new(SideRequestStatus.Failed, "ffmpeg broke");
        var failed = await client.GetAsync(url);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, failed.StatusCode);
        Assert.Contains("ffmpeg broke", await failed.Content.ReadAsStringAsync());
        await Write(r, "clip.corrections.2.wav", "RIFF");
        var ok = await client.GetAsync(url);
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Equal("audio/wav", ok.Content.Headers.ContentType?.MediaType);
        Assert.Equal("no-store", ok.Headers.CacheControl?.ToString());
        Assert.Equal("nosniff", ok.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).GetAsync(url)).StatusCode);
    }

    [Theory]
    [InlineData("speakers", """{"names":{}}""")]
    [InlineData("speakers/skip", null)]
    public async Task Saving_or_skipping_speakers_deletes_speaker_clips_only(string path, string? json)
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        await Write(r, "clip.speakers.1.wav", "RIFF");
        await Write(r, "clip.corrections.1.wav", "RIFF");
        await Write(r, "transcript.corrected.txt", "[Guest-1]: hi\n");
        var content = json is null ? null : new StringContent(json, Encoding.UTF8, "application/json");
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/{path}", content)).StatusCode);
        Assert.False(File.Exists(store.LocalPath(r.Tenant, r.Id, "clip.speakers.1.wav")));
        Assert.True(File.Exists(store.LocalPath(r.Tenant, r.Id, "clip.corrections.1.wav")));
    }
}
