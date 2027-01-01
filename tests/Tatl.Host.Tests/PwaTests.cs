using System.Net;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Tatl.Host.Tests;

public sealed class PwaTests : IDisposable
{
    private readonly string web = Directory.CreateTempSubdirectory("tatl-pwa").FullName;

    private readonly string data = Directory.CreateTempSubdirectory("tatl-test-pwa-").FullName;
    private WebApplicationFactory<Program>? host;

    public PwaTests()
    {
        File.WriteAllText(Path.Combine(web, "sw.js"), "const VERSION = '__TATL_VERSION__';");
        File.WriteAllText(Path.Combine(web, "app.css"), "body{}");
        File.WriteAllText(Path.Combine(web, "manifest.webmanifest"), """{"id":"/"}""");
    }

    public void Dispose()
    {
        host?.Dispose();
        Directory.Delete(data, true);
        Directory.Delete(web, true);
    }

    private HttpClient Client() => (host = new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
    {
        b.UseEnvironment("Development");
        b.UseSetting("Storage:DataRoot", data);
        b.UseSetting("Web:Dir", web);
    })).CreateClient();

    [Fact]
    public async Task Service_worker_is_stamped_and_not_cached()
    {
        var response = await Client().GetAsync("/sw.js");
        var body = await response.Content.ReadAsStringAsync();

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/javascript", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("no-cache", response.Headers.CacheControl!.ToString());
        Assert.DoesNotContain("__TATL_VERSION__", body);
        Assert.Contains(PwaVersion.Compute(web), body);
    }

    [Fact]
    public void Version_changes_when_a_file_changes()
    {
        var before = PwaVersion.Compute(web);
        File.WriteAllText(Path.Combine(web, "app.css"), "body{color:red}");

        Assert.Equal(12, before.Length);
        Assert.NotEqual(before, PwaVersion.Compute(web));
    }

    [Fact]
    public async Task Static_files_are_not_cached()
    {
        var response = await Client().GetAsync("/app.css");

        Assert.Equal("no-cache", response.Headers.CacheControl!.ToString());
    }

    [Fact]
    public async Task Manifest_has_the_manifest_type_and_an_id()
    {
        var response = await Client().GetAsync("/manifest.webmanifest");

        Assert.Equal("application/manifest+json", response.Content.Headers.ContentType!.MediaType);
        Assert.Contains("\"id\"", await response.Content.ReadAsStringAsync());
    }
}
