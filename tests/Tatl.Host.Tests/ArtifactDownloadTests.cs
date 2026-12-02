using System.Net;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class ArtifactDownloadTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly WebApplicationFactory<Program> host;

    public ArtifactDownloadTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services => services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings))));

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

    private async Task<Recording> Add(string artifact, string content)
    {
        var tenant = new TenantId("github", "1");
        var r = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync",
            [], [], "", RecordingState.Done, null);
        recordings.Items[r.Id] = r;
        await new Tatl.Adapters.DiskArtifactStore(root).Write(tenant, r.Id, artifact, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);
        return r;
    }

    [Fact]
    public async Task Owner_downloads_the_raw_transcript()
    {
        var r = await Add("transcript.raw.txt", "hello");
        var response = await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/transcript.raw.txt");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/plain; charset=utf-8", response.Content.Headers.ContentType!.ToString());
        Assert.Equal("attachment", response.Content.Headers.ContentDisposition!.DispositionType);
        Assert.Contains("Weekly sync transcript.raw.txt", response.Content.Headers.ContentDisposition.FileName);
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("hello", await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Another_tenant_gets_404()
    {
        var r = await Add("transcript.raw.txt", "hello");
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).GetAsync($"/api/recordings/{r.Id}/artifacts/transcript.raw.txt")).StatusCode);
    }

    [Fact]
    public async Task Other_artifact_names_get_404()
    {
        var r = await Add("audio.wav", "x");
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/audio.wav")).StatusCode);
    }

    [Fact]
    public async Task Missing_file_gets_404()
    {
        var r = await Add("audio.wav", "x");
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/transcript.raw.txt")).StatusCode);
    }
}
