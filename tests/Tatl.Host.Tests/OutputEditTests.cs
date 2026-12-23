using System.IO.Compression;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Pipeline;
using Xunit.Abstractions;

namespace Tatl.Host.Tests;

/// <summary>#565: the owner's own version of the final text.</summary>
public class OutputEditTests : IDisposable
{
    private static readonly TenantId Owner = new("github", "1");
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly Tatl.Adapters.DiskArtifactStore store;
    private readonly WebApplicationFactory<Program> host;
    private readonly ITestOutputHelper log;

    public OutputEditTests(ITestOutputHelper log)
    {
        this.log = log;
        store = new Tatl.Adapters.DiskArtifactStore(root);
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services => services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings))));
    }

    public void Dispose()
    {
        host.Dispose();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    private async Task<HttpClient> SignedIn(string userId = "1")
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private async Task<Recording> Add(string artifact = "output.md", RecordingState state = RecordingState.Done)
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync", [], [], "", state, null);
        recordings.Items[r.Id] = r;
        await Write(r, artifact, "# Tatl\n");
        return r;
    }

    private Task Write(Recording r, string name, string content) => store.Write(Owner, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);

    private async Task<string> Stored(Recording r, string name)
    {
        await using var s = await store.OpenRead(Owner, r.Id, name, default);
        return await new StreamReader(s!).ReadToEndAsync();
    }

    private async Task<JsonElement> Record(HttpClient client, Recording r) =>
        await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");

    private async Task<string> Version(HttpClient client, Recording r) => (await Record(client, r)).GetProperty("outputVersion").GetString()!;

    private async Task<HttpStatusCode> Save(HttpClient client, Recording r, string? text, string? baseVersion = null) =>
        (await client.PutAsJsonAsync($"/api/recordings/{r.Id}/output", new { text, baseVersion = baseVersion ?? await Version(client, r) })).StatusCode;

    private static async Task<string> Zipped(HttpClient client, Recording r)
    {
        using var zip = new ZipArchive(await client.GetStreamAsync($"/api/recordings/outputs.zip?id={r.Id}"));
        using var reader = new StreamReader(Assert.Single(zip.Entries).Open());
        return await reader.ReadToEndAsync();
    }

    private async Task AssertShown(HttpClient client, Recording r, string text, string heading)
    {
        Assert.Equal(text, await client.GetStringAsync($"/api/recordings/{r.Id}/artifacts/output.md"));
        Assert.Contains($"<h3>{heading}</h3>", await client.GetStringAsync($"/api/recordings/{r.Id}/output-view"));
        Assert.Equal(text, await Zipped(client, r));
        // The web page is ready only when it was made from the shown text.
        await Write(r, "output.html", "<p></p>");
        await Write(r, "output.html.source", HtmlOutput.SourceHash(Encoding.UTF8.GetBytes(text)));
        Assert.Equal("ready", (await Record(client, r)).GetProperty("outputHtml").GetString());
    }

    [Theory]
    [InlineData("output.md")]
    [InlineData("summary.md")]
    public async Task A_save_is_shown_everywhere_and_going_back_shows_the_text_of_Tatl(string artifact)
    {
        var r = await Add(artifact);
        var client = await SignedIn();
        var before = await Record(client, r);
        Assert.False(before.GetProperty("outputEdited").GetBoolean());
        log.WriteLine($"before: {Fields(before)}");

        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "# Mine\r\nLine\r"));

        var after = await Record(client, r);
        log.WriteLine($"after:  {Fields(after)}");
        Assert.True(after.GetProperty("outputEdited").GetBoolean());
        Assert.NotEqual(before.GetProperty("outputVersion").GetString(), after.GetProperty("outputVersion").GetString());
        await AssertShown(client, r, "# Mine\nLine\n", "Mine");
        Assert.Equal("# Tatl\n", await Stored(r, artifact));

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/recordings/{r.Id}/output/edit")).StatusCode);

        var reverted = await Record(client, r);
        Assert.False(reverted.GetProperty("outputEdited").GetBoolean());
        Assert.Equal(before.GetProperty("outputVersion").GetString(), reverted.GetProperty("outputVersion").GetString());
        Assert.Equal("outdated", reverted.GetProperty("outputHtml").GetString());
        await AssertShown(client, r, "# Tatl\n", "Tatl");

        static string Fields(JsonElement e) => $"outputEdited={e.GetProperty("outputEdited")} outputVersion={e.GetProperty("outputVersion")} outputHtml={e.GetProperty("outputHtml")}";
    }

    [Fact]
    public async Task A_save_on_an_old_version_is_409_and_changes_nothing()
    {
        var r = await Add();
        var client = await SignedIn();
        var old = await Version(client, r);
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "# One", old));
        var stored = await Stored(r, CurrentOutput.EditedArtifact);
        Assert.Equal(HttpStatusCode.Conflict, await Save(client, r, "# Two", old));
        Assert.Equal(stored, await Stored(r, CurrentOutput.EditedArtifact));
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "# Three"));
        await AssertShown(client, r, "# Three", "Three");
    }

    [Fact]
    public async Task An_empty_or_too_large_text_is_400()
    {
        var r = await Add();
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.BadRequest, await Save(client, r, null));
        Assert.Equal(HttpStatusCode.BadRequest, await Save(client, r, " \n"));
        Assert.Equal(HttpStatusCode.BadRequest, await Save(client, r, new string('é', 512 * 1024 + 1))); // the limit counts bytes
        Assert.False((await Record(client, r)).GetProperty("outputEdited").GetBoolean());
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, new string('a', 1024 * 1024)));
    }

    [Fact]
    public async Task A_recording_that_is_not_Done_or_has_no_output_is_409()
    {
        var client = await SignedIn();
        var writing = await Add(state: RecordingState.Writing);
        Assert.Equal(HttpStatusCode.Conflict, await Save(client, writing, "# Mine"));
        var empty = await Add("transcript.raw.txt");
        Assert.Equal(HttpStatusCode.Conflict, await Save(client, empty, "# Mine", "x"));
    }

    [Fact]
    public async Task Another_tenant_gets_404_and_changes_nothing()
    {
        var r = await Add();
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "# Mine"));
        var version = await Version(client, r);
        var other = await SignedIn("2");
        Assert.Equal(HttpStatusCode.NotFound, await Save(other, r, "# Theirs", version));
        Assert.Equal(HttpStatusCode.NotFound, (await other.DeleteAsync($"/api/recordings/{r.Id}/output/edit")).StatusCode);
        await AssertShown(client, r, "# Mine", "Mine");
    }

    [Fact]
    public async Task Raw_HTML_in_the_owners_version_stays_off()
    {
        var r = await Add();
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "<script>alert(1)</script>"));
        Assert.DoesNotContain("<script>", await client.GetStringAsync($"/api/recordings/{r.Id}/output-view"));
    }

    [Fact]
    public async Task Retry_needs_replaceEdits_while_the_owners_version_exists()
    {
        var r = await Add(state: RecordingState.Done);
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "# Mine"));
        recordings.Items[r.Id] = r with { State = RecordingState.Failed };

        var refused = await client.PostAsync($"/api/recordings/{r.Id}/retry", null);
        Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
        Assert.Equal("output-edited", (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString());
        Assert.Empty(recordings.Retried);

        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/retry?replaceEdits=true", null)).StatusCode);
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task A_new_output_drops_the_owners_version()
    {
        var r = await Add();
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.NoContent, await Save(client, r, "# Mine"));
        await Write(r, "output.md", "# Again\n");

        Assert.False((await Record(client, r)).GetProperty("outputEdited").GetBoolean());
        await AssertShown(client, r, "# Again\n", "Again");
        recordings.Items[r.Id] = r with { State = RecordingState.Failed };
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
    }
}
