using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Host.Tests;

public class RetryTests : IDisposable
{
    private readonly MemoryRecordings recordings = new();
    private readonly WebApplicationFactory<Program> host;
    private readonly FakeSteps steps = new();

    private sealed class FakeSteps : IStepStore, IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public readonly Dictionary<string, StepRecord> Records = [];
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Records.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Records[r.Step] = r; return Task.CompletedTask; }
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) => Task.CompletedTask;
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(new MemoryStream([1, 2, 3]));
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    public RetryTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<IArtifactStore>(steps));
                services.AddSingleton<IStepStore>(steps);
            }));

    public void Dispose() => host.Dispose();

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private Recording Add(RecordingState state)
    {
        var r = new Recording(Guid.NewGuid(), new TenantId("github", "1"), "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t",
            [], [], "", state, state == RecordingState.Failed ? "boom" : null);
        recordings.Items[r.Id] = r;
        return r;
    }

    [Fact]
    public async Task Retry_from_Failed_queues_and_enqueues()
    {
        var r = Add(RecordingState.Failed);
        var response = await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/retry", null);
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal(RecordingState.Queued, recordings.Items[r.Id].State);
        Assert.Null(recordings.Items[r.Id].FailureReason);
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task Confirm_on_AwaitingDetails_is_202_and_queues()
    {
        var r = Add(RecordingState.AwaitingDetails);
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/confirm", null)).StatusCode);
        Assert.Equal((RecordingState.Queued, true), (recordings.Items[r.Id].State, recordings.Items[r.Id].DetailsConfirmed));
    }

    [Fact]
    public async Task Confirm_on_Transcribing_is_204_and_sets_the_flag()
    {
        var r = Add(RecordingState.Transcribing) with { DetailsConfirmed = false };
        recordings.Items[r.Id] = r;
        Assert.Equal(HttpStatusCode.NoContent, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/confirm", null)).StatusCode);
        Assert.Equal((RecordingState.Transcribing, true), (recordings.Items[r.Id].State, recordings.Items[r.Id].DetailsConfirmed));
    }

    [Fact]
    public async Task Confirm_of_another_tenant_is_404_and_signed_out_is_401()
    {
        var r = Add(RecordingState.AwaitingDetails);
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).PostAsync($"/api/recordings/{r.Id}/confirm", null)).StatusCode);
        var anonymous = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.PostAsync($"/api/recordings/{r.Id}/confirm", null)).StatusCode);
        Assert.Equal(RecordingState.AwaitingDetails, recordings.Items[r.Id].State);
    }

    [Fact]
    public async Task Retry_from_Transcribing_is_202_without_a_live_job_and_409_with_one()
    {
        var r = Add(RecordingState.Transcribing);
        var client = await SignedIn("1");
        recordings.LiveJob = true;
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        recordings.LiveJob = false;
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
    }

    [Fact]
    public async Task Retry_from_Done_is_409()
    {
        var r = Add(RecordingState.Done);
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        Assert.Empty(recordings.Retried);
    }

    private async Task<Recording> DoneWithTranscript(string storedLocales)
    {
        var r = Add(RecordingState.Done) with { Locales = "nl-NL" };
        recordings.Items[r.Id] = r;
        steps.Records["transcribe"] = new StepRecord(r.Id, "transcribe",
            await Tatl.Pipeline.TranscribeStep.ComputeFingerprint(new MemoryStream([1, 2, 3]), storedLocales, default), "transcript.raw.txt", DateTimeOffset.UtcNow);
        return r;
    }

    [Fact]
    public async Task Retry_from_Done_with_unchanged_locales_is_409()
    {
        var r = await DoneWithTranscript("nl-NL");
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        Assert.Empty(recordings.Retried);
    }

    [Fact]
    public async Task Retry_from_Done_after_Accept_anyway_with_unchanged_locales_is_409()
    {
        var r = await DoneWithTranscript("nl-NL");
        steps.Records["transcribe"] = steps.Records["transcribe"] with { Fingerprint = steps.Records["transcribe"].Fingerprint + StepRecord.AcceptedSuffix };
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
    }

    [Fact]
    public async Task Retry_from_Done_with_changed_locales_is_202_and_the_flag_is_set_after_a_patch()
    {
        var r = await DoneWithTranscript("nl-NL,en-US");
        var client = await SignedIn("1");
        var patched = await client.PatchAsJsonAsync($"/api/recordings/{r.Id}", new { locales = "nl-NL" });
        Assert.True((await patched.Content.ReadFromJsonAsync<System.Text.Json.JsonElement>()).GetProperty("transcriptOutdated").GetBoolean());
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        Assert.Equal(RecordingState.Queued, recordings.Items[r.Id].State);
    }

    [Fact]
    public async Task Retry_of_another_tenants_recording_is_404()
    {
        var r = Add(RecordingState.Failed);
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        Assert.Equal(RecordingState.Failed, recordings.Items[r.Id].State);
    }
}
