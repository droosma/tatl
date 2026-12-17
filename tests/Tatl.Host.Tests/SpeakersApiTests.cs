using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.TestSupport;
using Tatl.Core.Pipeline;

namespace Tatl.Host.Tests;

[Collection("UsageMetrics")]
public class SpeakersApiTests : IDisposable
{
    private sealed class MemorySteps : IStepStore
    {
        public readonly Dictionary<string, StepRecord> Records = [];
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Records.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Records[r.Step] = r; return Task.CompletedTask; }
    }

    // Guest-1 has 7 lines (one longer each time), Guest-2 one line.
    private static readonly string Transcript = string.Join("\n",
        Enumerable.Range(1, 7).Select(i => $"[Guest-1]: {new string('x', i)}").Append("[Guest-2]: hello")) + "\n";
    private static readonly TenantId Owner = new("github", "1");
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly MemorySteps steps = new();
    private readonly Tatl.Adapters.DiskArtifactStore store;
    private readonly WebApplicationFactory<Program> host;

    public SpeakersApiTests()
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
                services.Replace(ServiceDescriptor.Singleton<IStepStore>(steps));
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

    private async Task<Recording> Add(RecordingState state)
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync", ["Ann", "Bob"], [], "", state, null);
        recordings.Items[r.Id] = r;
        await Write(r, "transcript.corrected.txt", Transcript);
        await Write(r, "speakers.proposal.json", """[{"label":"Guest-1","attendee":"Ann","reason":"Bob greets her"}]""");
        return r;
    }

    private Task Write(Recording r, string name, string content) => store.Write(r.Tenant, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);

    private static StringContent Body(object o) => new(JsonSerializer.Serialize(o), Encoding.UTF8, "application/json");

    [Fact]
    public async Task Get_returns_labels_with_proposal_excerpts_and_paging_flag()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var json = await (await SignedIn("1")).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/speakers");
        Assert.Equal(["Ann", "Bob"], json.GetProperty("attendees").EnumerateArray().Select(a => a.GetString()));
        var labels = json.GetProperty("labels");
        Assert.Equal(2, labels.GetArrayLength());
        var g1 = labels[0];
        Assert.Equal("Guest-1", g1.GetProperty("label").GetString());
        Assert.Equal("Ann", g1.GetProperty("proposal").GetProperty("attendee").GetString());
        Assert.Equal("Bob greets her", g1.GetProperty("proposal").GetProperty("reason").GetString());
        Assert.Equal(5, g1.GetProperty("excerpts").GetArrayLength());
        Assert.True(g1.GetProperty("hasMore").GetBoolean());
        Assert.Equal(JsonValueKind.Null, labels[1].GetProperty("proposal").ValueKind);
        Assert.False(labels[1].GetProperty("hasMore").GetBoolean());
        Assert.Equal(JsonValueKind.Null, json.GetProperty("asking").ValueKind);
    }

    [Fact]
    public async Task Get_returns_the_sample_line_and_null_without_the_response_file()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var client = await SignedIn("1");
        var url = $"/api/recordings/{r.Id}/speakers";
        var without = await client.GetFromJsonAsync<JsonElement>(url);
        Assert.Equal(JsonValueKind.Null, without.GetProperty("labels")[0].GetProperty("sample").ValueKind);

        // 8 lines of 4 s: Guest-1 has lines 1-7, the longest text is line 7. Guest-2 has line 8.
        var phrases = Enumerable.Range(1, 8).Select(i => new { speaker = i == 8 ? 2 : 1, offsetMilliseconds = i * 4000, durationMilliseconds = 4000, text = "x" });
        await Write(r, "speech.response.json", JsonSerializer.Serialize(new { phrases }));
        var with = await client.GetFromJsonAsync<JsonElement>(url);
        Assert.Equal(7, with.GetProperty("labels")[0].GetProperty("sample").GetProperty("line").GetInt32());
        Assert.Equal(8, with.GetProperty("labels")[1].GetProperty("sample").GetProperty("line").GetInt32());
    }

    [Fact]
    public async Task Saving_the_names_deletes_the_sample_clips()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        await Write(r, "clip.speakers.7.wav", "wav");
        var body = Body(new Dictionary<string, object> { ["names"] = new Dictionary<string, string?> { ["Guest-1"] = "Ann", ["Guest-2"] = null } });
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/speakers", body)).StatusCode);
        Assert.False(File.Exists(store.LocalPath(r.Tenant, r.Id, "clip.speakers.7.wav")));
    }

    [Fact]
    public async Task Excerpts_skip_5_gives_the_last_page()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var json = await (await SignedIn("1")).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/speakers/excerpts?label=Guest-1&skip=5");
        Assert.Equal(2, json.GetProperty("excerpts").GetArrayLength());
        Assert.False(json.GetProperty("hasMore").GetBoolean());
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/speakers/excerpts?label=Nope")).StatusCode);
    }

    [Fact]
    public async Task Post_names_with_unknown_name_or_label_is_400_and_writes_nothing()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync($"/api/recordings/{r.Id}/speakers", Body(new { names = new { Guest_1 = "x" } }))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync($"/api/recordings/{r.Id}/speakers", Body(new Dictionary<string, object> { ["names"] = new Dictionary<string, string?> { ["Guest-1"] = "Zed" } }))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync($"/api/recordings/{r.Id}/speakers", Body(new Dictionary<string, object> { ["names"] = new Dictionary<string, string?> { ["Guest-9"] = "Ann" } }))).StatusCode);
        Assert.False(File.Exists(store.LocalPath(r.Tenant, r.Id, "speakers.json")));
        Assert.Empty(recordings.Retried);
    }

    [Fact]
    public async Task Post_valid_names_writes_the_map_and_queues()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var body = Body(new Dictionary<string, object> { ["names"] = new Dictionary<string, string?> { ["Guest-1"] = "Ann", ["Guest-2"] = null } });
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/speakers", body)).StatusCode);
        var map = JsonDocument.Parse(await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json"))).RootElement;
        Assert.Equal("Ann", map.GetProperty("Guest-1").GetString());
        Assert.Equal(JsonValueKind.Null, map.GetProperty("Guest-2").ValueKind);
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task Saving_names_counts_kept_changed_not_attendee_and_skipped_labels()
    {
        var r = await Add(RecordingState.AwaitingSpeakers); // proposal: Guest-1 is Ann
        using var metrics = new MetricCapture();
        var client = await SignedIn("1");
        var kept = Body(new Dictionary<string, object> { ["names"] = new Dictionary<string, string?> { ["Guest-1"] = "Ann" } });
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers", kept)).StatusCode);
        recordings.Items[r.Id] = r; // the fake repository moved it to Queued
        var other = Body(new Dictionary<string, object> { ["names"] = new Dictionary<string, string?> { ["Guest-1"] = "Bob", ["Guest-2"] = null } });
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers", other)).StatusCode);
        recordings.Items[r.Id] = r;
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/skip", null)).StatusCode);
        Assert.Equal(1, metrics.Sum("tatl.speakers.labels", "result", "kept"));
        Assert.Equal(1, metrics.Sum("tatl.speakers.labels", "result", "changed"));
        Assert.Equal(1, metrics.Sum("tatl.speakers.labels", "result", "not_attendee"));
        Assert.Equal(3, metrics.Sum("tatl.speakers.labels", "result", "skipped")); // Guest-2 once, then both labels on the skip
    }

    [Fact]
    public async Task Skip_writes_an_empty_map_and_queues()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/speakers/skip", null)).StatusCode);
        Assert.Equal("{}", await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json")));
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task Ask_writes_the_ask_and_queues_but_only_in_AwaitingSpeakers()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/ask", Body(new { label = "Guest-1", lines = new[] { 2, 3 } }))).StatusCode);
        var ask = JsonDocument.Parse(await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.ask.json"))).RootElement;
        Assert.Equal("Guest-1", ask.GetProperty("label").GetString());
        Assert.Equal([r.Id], recordings.Retried);
        var json = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/speakers");
        Assert.Equal("Guest-1", json.GetProperty("asking").GetString());

        var done = await Add(RecordingState.Done);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{done.Id}/speakers/ask", Body(new { label = "Guest-1", lines = new[] { 1 } }))).StatusCode);
        Assert.False(File.Exists(store.LocalPath(done.Tenant, done.Id, "speakers.ask.json")));
    }

    [Fact]
    public async Task Reopen_needs_a_step_record_and_sets_AwaitingSpeakers()
    {
        var r = await Add(RecordingState.Done);
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/reopen", null)).StatusCode);
        steps.Records["speakers"] = new StepRecord(r.Id, "speakers", "f", "transcript.named.txt", DateTimeOffset.UtcNow);
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/reopen", null)).StatusCode);
        Assert.Equal(RecordingState.AwaitingSpeakers, recordings.Items[r.Id].State);
    }

    [Fact]
    public async Task Named_transcript_is_downloadable()
    {
        var r = await Add(RecordingState.Done);
        await Write(r, "transcript.named.txt", "[Ann]: hi\n");
        Assert.Equal("[Ann]: hi\n", await (await SignedIn("1")).GetStringAsync($"/api/recordings/{r.Id}/artifacts/transcript.named.txt"));
    }

    [Fact]
    public async Task Another_tenant_gets_404_on_every_endpoint()
    {
        var r = await Add(RecordingState.AwaitingSpeakers);
        steps.Records["speakers"] = new StepRecord(r.Id, "speakers", "f", "x", DateTimeOffset.UtcNow);
        var c = await SignedIn("2");
        var b = $"/api/recordings/{r.Id}/speakers";
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync(b)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await c.GetAsync(b + "/excerpts?label=Guest-1")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await c.PostAsync(b + "/ask", Body(new { label = "Guest-1", lines = new[] { 1 } }))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await c.PostAsync(b, Body(new { names = new Dictionary<string, string?>() }))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await c.PostAsync(b + "/skip", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await c.PostAsync(b + "/reopen", null)).StatusCode);
        Assert.Empty(recordings.Retried);
    }
}
