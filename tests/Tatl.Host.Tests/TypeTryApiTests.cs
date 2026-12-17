using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Host.Tests;

public class TypeTryApiTests : IDisposable
{
    private sealed class Queue : ISideRequestQueue
    {
        public readonly List<(Guid Recording, string Kind, string Key)> Live = [];
        public SideRequestState? State;
        public Task<bool> Enqueue(TenantId t, Guid r, string k, string key, CancellationToken ct) { Live.Add((r, k, key)); return Task.FromResult(true); }
        public Task<SideRequest?> Lease(TimeSpan d, CancellationToken ct) => throw new NotSupportedException();
        public Task Complete(SideRequest r, CancellationToken ct) => throw new NotSupportedException();
        public Task Fail(SideRequest r, string reason, CancellationToken ct) => throw new NotSupportedException();
        public Task<SideRequestState?> Latest(TenantId t, Guid r, string k, string key, CancellationToken ct) =>
            Task.FromResult(State ?? (Live.Contains((r, k, key)) ? new SideRequestState(SideRequestStatus.Pending, null) : null));
    }

    private sealed class Token : IClaudeConnectionStore
    {
        public bool Configured = true;
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<ClaudeConnection?>(Configured ? new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>("x");
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly Queue queue = new();
    private readonly WebApplicationFactory<Program> host;
    private readonly Tatl.Adapters.DiskArtifactStore store;
    private static readonly TenantId Owner = new("github", "1");

    private readonly Token token = new();

    public TypeTryApiTests()
    {
        store = new(root);
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<ISideRequestQueue>(queue));
                services.Replace(ServiceDescriptor.Singleton<IClaudeConnectionStore>(token));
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

    private Recording Add(RecordingState state = RecordingState.Done, int ageDays = 0, TenantId? tenant = null)
    {
        var r = new Recording(Guid.NewGuid(), tenant ?? Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow.AddDays(-ageDays), null, "Weekly sync", [], [], "", state, null);
        recordings.Items[r.Id] = r;
        return r;
    }

    private Task<bool> Has(Recording r, string name) => store.OpenRead(Owner, r.Id, name, default).ContinueWith(t => t.Result is not null);

    private static Task<HttpResponseMessage> Post(HttpClient c, Guid? id, string text) => c.PostAsJsonAsync("/api/types/try", new { recordingId = id, instructions = text });

    [Fact]
    public async Task A_trial_is_accepted_and_the_newest_finished_recording_is_the_default()
    {
        Add(ageDays: 5);
        var newest = Add(ageDays: 1);
        Add(RecordingState.Writing);
        var response = await Post(await SignedIn("1"), null, "Write haiku.");
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(newest.Id, json.GetProperty("recordingId").GetGuid());
        Assert.True(json.GetProperty("trial").GetBoolean());
        Assert.Contains(newest.Id, queue.Live.Select(l => l.Recording));
        Assert.Equal(TypeTry.Kind, queue.Live[0].Kind);
        Assert.Equal(RecordingState.Done, recordings.Items[newest.Id].State);
    }

    [Fact]
    public async Task The_result_is_working_then_ready_with_safe_html()
    {
        var r = Add();
        var c = await SignedIn("1");
        await Post(c, r.Id, "Write haiku.");
        Assert.Equal("working", JsonDocument.Parse(await c.GetStringAsync("/api/types/try")).RootElement.GetProperty("state").GetString());

        queue.State = new SideRequestState(SideRequestStatus.Done, null);
        await store.Write(Owner, r.Id, TypeTry.OutputArtifact, new MemoryStream(Encoding.UTF8.GetBytes("# Hi\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))")), default);
        var ready = JsonDocument.Parse(await c.GetStringAsync("/api/types/try")).RootElement;
        Assert.Equal("ready", ready.GetProperty("state").GetString());
        var html = ready.GetProperty("html").GetString()!;
        Assert.DoesNotContain("<script", html);
        Assert.DoesNotContain("javascript:", html);
    }

    [Fact]
    public async Task A_failure_gives_its_reason()
    {
        var r = Add();
        var c = await SignedIn("1");
        await Post(c, r.Id, "Write haiku.");
        queue.State = new SideRequestState(SideRequestStatus.Failed, "claude-usage-limit");
        var json = JsonDocument.Parse(await c.GetStringAsync("/api/types/try")).RootElement;
        Assert.Equal("failed", json.GetProperty("state").GetString());
        Assert.Equal("claude-usage-limit", json.GetProperty("reason").GetString());
        Assert.Equal(RecordingState.Done, recordings.Items[r.Id].State);
    }

    [Fact]
    public async Task A_second_trial_replaces_the_first_on_any_recording()
    {
        var a = Add();
        var b = Add();
        var c = await SignedIn("1");
        await Post(c, a.Id, "one");
        await Post(c, b.Id, "two");
        Assert.False(await Has(a, TypeTry.KeyArtifact));
        Assert.False(await Has(a, TypeTry.InstructionsArtifact));
        Assert.True(await Has(b, TypeTry.KeyArtifact));
        Assert.Equal(b.Title, JsonDocument.Parse(await c.GetStringAsync("/api/types/try")).RootElement.GetProperty("title").GetString());
    }

    [Fact]
    public async Task Another_tenant_gets_404_and_nothing_is_stored()
    {
        var r = Add();
        var other = await SignedIn("2");
        Assert.Equal(HttpStatusCode.NotFound, (await Post(other, r.Id, "x")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync("/api/types/try")).StatusCode);
        await Post(await SignedIn("1"), r.Id, "x");
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync("/api/types/try")).StatusCode);
    }

    [Fact]
    public async Task Bad_input_and_a_recording_that_is_not_finished_are_rejected()
    {
        var c = await SignedIn("1");
        var writing = Add(RecordingState.Writing);
        var done = Add();
        Assert.Equal(HttpStatusCode.Conflict, (await Post(c, writing.Id, "x")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post(c, done.Id, "")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Post(c, done.Id, new string('x', OutputTypeValidator.MaxInstructions + 1))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Post(c, Guid.NewGuid(), "x")).StatusCode);
        Assert.Empty(queue.Live);
        token.Configured = false;
        Assert.Equal(HttpStatusCode.Conflict, (await Post(c, done.Id, "x")).StatusCode);
    }
}
