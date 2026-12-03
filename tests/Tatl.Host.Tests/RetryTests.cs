using System.Net;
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

    public RetryTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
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

    [Fact]
    public async Task Retry_of_another_tenants_recording_is_404()
    {
        var r = Add(RecordingState.Failed);
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        Assert.Equal(RecordingState.Failed, recordings.Items[r.Id].State);
    }
}
