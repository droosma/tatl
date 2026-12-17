using System.Net;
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

public class OutputHtmlTests : IDisposable
{
    private sealed class Queue : ISideRequestQueue
    {
        public readonly List<(Guid Recording, string Kind, string Key)> Live = [];
        public SideRequestState? State;
        public Task<bool> Enqueue(TenantId t, Guid r, string k, string key, CancellationToken ct)
        {
            if (Live.Contains((r, k, key))) return Task.FromResult(false);
            Live.Add((r, k, key));
            return Task.FromResult(true);
        }
        public Task<SideRequest?> Lease(TimeSpan d, CancellationToken ct) => throw new NotSupportedException();
        public Task Complete(SideRequest r, CancellationToken ct) => throw new NotSupportedException();
        public Task Fail(SideRequest r, string reason, CancellationToken ct) => throw new NotSupportedException();
        public Task<SideRequestState?> Latest(TenantId t, Guid r, string k, string key, CancellationToken ct) =>
            Task.FromResult(State ?? (Live.Contains((r, k, key)) ? new SideRequestState(SideRequestStatus.Pending, null) : null));
    }

    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly Queue queue = new();
    private readonly WebApplicationFactory<Program> host;
    private static readonly TenantId Owner = new("github", "1");

    public OutputHtmlTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<ISideRequestQueue>(queue));
            }));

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

    private Task Put(Recording r, string name, string content) =>
        new Tatl.Adapters.DiskArtifactStore(root).Write(Owner, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);

    private Recording Add()
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync", [], [], "", RecordingState.Done, null);
        recordings.Items[r.Id] = r;
        return r;
    }

    private static string Hash(string md) => HtmlOutput.SourceHash(Encoding.UTF8.GetBytes(md));

    private async Task<(string Status, string? Reason)> View(Recording r)
    {
        var json = JsonDocument.Parse(await (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}")).Content.ReadAsStringAsync()).RootElement;
        return (json.GetProperty("outputHtml").GetString()!, json.GetProperty("outputHtmlReason").GetString());
    }

    [Fact]
    public async Task Post_without_output_is_409_and_unknown_is_404()
    {
        var r = Add();
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/output-html", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsync($"/api/recordings/{Guid.NewGuid()}/output-html", null)).StatusCode);
        Assert.Empty(queue.Live);
    }

    [Fact]
    public async Task Post_enqueues_once_then_200_when_valid()
    {
        var r = Add();
        await Put(r, "summary.md", "# hi"); // legacy name counts
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/output-html", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/output-html", null)).StatusCode);
        Assert.Equal([(r.Id, "html", Hash("# hi"))], queue.Live);

        await Put(r, "output.html", "<p>hi</p>");
        await Put(r, "output.html.source", Hash("# hi"));
        Assert.Equal(HttpStatusCode.OK, (await client.PostAsync($"/api/recordings/{r.Id}/output-html", null)).StatusCode);
        Assert.Single(queue.Live);
    }

    [Fact]
    public async Task Output_view_is_html_for_output_and_legacy_summary_and_404_otherwise()
    {
        var r = Add();
        var client = await SignedIn("1");
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/recordings/{r.Id}/output-view")).StatusCode);
        await Put(r, "summary.md", "# Legacy");
        var response = await client.GetAsync($"/api/recordings/{r.Id}/output-view");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("no-store", response.Headers.CacheControl!.ToString());
        Assert.Contains("<h3>Legacy</h3>", await response.Content.ReadAsStringAsync());
        await Put(r, "output.md", "# New");
        Assert.Contains("<h3>New</h3>", await (await client.GetAsync($"/api/recordings/{r.Id}/output-view")).Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).GetAsync($"/api/recordings/{r.Id}/output-view")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/recordings/{Guid.NewGuid()}/output-view")).StatusCode);
    }

    [Fact]
    public async Task View_reports_the_five_statuses()
    {
        var r = Add();
        Assert.Equal(("none", null), await View(r));
        await Put(r, "output.md", "# a");
        Assert.Equal(("none", null), await View(r));
        queue.Live.Add((r.Id, "html", Hash("# a")));
        Assert.Equal(("pending", null), await View(r));
        queue.Live.Clear();
        queue.State = new SideRequestState(SideRequestStatus.Failed, "claude-failed");
        Assert.Equal(("failed", "claude-failed"), await View(r));
        queue.State = null;
        await Put(r, "output.html", "<p>a</p>");
        await Put(r, "output.html.source", Hash("# old"));
        Assert.Equal(("outdated", null), await View(r));
        await Put(r, "output.html.source", Hash("# a"));
        Assert.Equal(("ready", null), await View(r));
    }

    [Fact]
    public async Task Download_is_a_sandboxed_attachment_and_tenant_scoped()
    {
        var r = Add();
        await Put(r, "output.html", "<p>hi</p>");
        var response = await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/artifacts/output.html");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html; charset=utf-8", response.Content.Headers.ContentType!.ToString());
        Assert.Equal("attachment", response.Content.Headers.ContentDisposition!.DispositionType);
        Assert.EndsWith(" - Weekly sync.html", response.Content.Headers.ContentDisposition.FileName!.Trim('"'));
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal($"{HtmlOutput.Csp}; sandbox", response.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).GetAsync($"/api/recordings/{r.Id}/artifacts/output.html")).StatusCode);
    }
}
