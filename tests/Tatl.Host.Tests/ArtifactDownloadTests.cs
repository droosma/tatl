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
        Assert.EndsWith(" - Weekly sync - transcript.txt", response.Content.Headers.ContentDisposition.FileName!.Trim('"'));
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("hello", await response.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData("transcript.raw.txt", "transcript")]
    [InlineData("transcript.corrected.txt", "transcript-corrected")]
    [InlineData("transcript.named.txt", "transcript-corrected-names")]
    public async Task Transcripts_are_named_like_the_output(string name, string kind)
    {
        var r = await Add(name, "x");
        var date = r.UploadedAt.ToString("yyyy-MM-dd");
        var response = await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/{name}");
        Assert.Equal($"{date} - Weekly sync - {kind}.txt", response.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
    }

    [Fact]
    public async Task Output_md_falls_back_to_legacy_md_with_the_dated_name()
    {
        var r = await Add("summary.md", "# old");
        var response = await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/output.md");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("# old", await response.Content.ReadAsStringAsync());
        Assert.EndsWith(" - Weekly sync.md", response.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
    }

    [Theory]
    [InlineData("transcript.raw.txt", "text/plain; charset=utf-8")]
    [InlineData("transcript.corrected.txt", "text/plain; charset=utf-8")]
    [InlineData("transcript.corrections.json", "application/json")]
    public async Task Each_allow_listed_name_is_served_with_its_type(string name, string type)
    {
        var r = await Add(name, "x");
        var response = await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/{name}");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(type, response.Content.Headers.ContentType!.ToString());
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
    }

    [Theory]
    [InlineData("correct.state.json")]
    [InlineData("speech.response.json")]
    [InlineData("..%2Fx")]
    public async Task Internal_artifacts_get_404(string name)
    {
        var r = await Add(name.StartsWith("..") ? "x" : name, "x");
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/{name}")).StatusCode);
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

    private async Task<Recording> AddOutput(string userId, string artifact, string content, string title = "Weekly sync")
    {
        var tenant = new TenantId("github", userId);
        var r = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 1, new DateTimeOffset(2026, 12, 5, 9, 0, 0, TimeSpan.Zero), null, title,
            [], [], "", RecordingState.Done, null);
        recordings.Items[r.Id] = r;
        if (artifact.Length > 0)
            await new Tatl.Adapters.DiskArtifactStore(root).Write(tenant, r.Id, artifact, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);
        return r;
    }

    private static string ZipUrl(params object[] ids) => "/api/recordings/outputs.zip?" + string.Join("&", ids.Select(i => "id=" + i));

    private static async Task<Dictionary<string, string>> Entries(HttpResponseMessage response)
    {
        using var zip = new System.IO.Compression.ZipArchive(await response.Content.ReadAsStreamAsync());
        return zip.Entries.ToDictionary(e => e.FullName, e => new StreamReader(e.Open()).ReadToEnd());
    }

    [Fact]
    public async Task Zip_holds_current_and_legacy_outputs_with_single_download_names()
    {
        var a = await AddOutput("1", "output.md", "# a", "One");
        var b = await AddOutput("1", "summary.md", "# b", "Two");
        var response = await (await SignedIn("1")).GetAsync(ZipUrl(a.Id, b.Id));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/zip", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("no-store", response.Headers.CacheControl!.ToString());
        Assert.Matches(@"^Tatl outputs \d{4}-\d{2}-\d{2}\.zip$", response.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
        Assert.Equal(new Dictionary<string, string> { ["2026-12-05 - One.md"] = "# a", ["2026-12-05 - Two.md"] = "# b" }, await Entries(response));
    }

    [Fact]
    public async Task Zip_gives_the_second_of_two_equal_names_a_number()
    {
        var a = await AddOutput("1", "output.md", "# a");
        var b = await AddOutput("1", "output.md", "# b");
        var entries = await Entries(await (await SignedIn("1")).GetAsync(ZipUrl(a.Id, b.Id)));
        Assert.Equal(["2026-12-05 - Weekly sync (2).md", "2026-12-05 - Weekly sync.md"], entries.Keys.Order().ToArray());
    }

    [Fact]
    public async Task Zip_skips_other_tenants_unknown_ids_and_recordings_without_output()
    {
        var own = await AddOutput("1", "output.md", "# mine", "Mine");
        var foreign = await AddOutput("2", "output.md", "# theirs", "Theirs");
        var empty = await AddOutput("1", "", "", "Empty");
        var client = await SignedIn("1");
        var entries = await Entries(await client.GetAsync(ZipUrl(own.Id, foreign.Id, empty.Id, Guid.NewGuid())));
        Assert.Equal(["2026-12-05 - Mine.md"], entries.Keys.ToArray());
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(ZipUrl(foreign.Id, empty.Id))).StatusCode);
    }

    [Fact]
    public async Task Zip_rejects_no_id_a_bad_id_and_101_ids()
    {
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/recordings/outputs.zip")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/recordings/outputs.zip?id=nope")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync(ZipUrl(Enumerable.Range(0, 101).Select(_ => (object)Guid.NewGuid()).ToArray()))).StatusCode);
    }

    [Fact]
    public async Task Zip_needs_a_login_like_the_other_endpoints()
    {
        var anonymous = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        var other = await anonymous.GetAsync("/api/recordings");
        Assert.Equal(other.StatusCode, (await anonymous.GetAsync(ZipUrl(Guid.NewGuid()))).StatusCode);
    }
}
