using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Core;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

public class ConnectionTestApiTests
{
    private const string Key = "0123456789abcdefABCD";
    private const string Token = "sk-ant-oat01-0123456789abcdefWXYZ";
    private static readonly object SpeechBody = new { endpoint = "https://mine.cognitiveservices.azure.com/", key = Key };

    private static (WebApplicationFactory<Program> Host, InMemoryConnectionTests Tests) Host()
    {
        var tests = new InMemoryConnectionTests();
        var host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(s => s
                .AddSingleton<IConnectionTests>(tests)
                .AddSingleton<ISpeechConnectionStore>(new SpeechSettingsTests.MemoryStore(tests))
                .AddSingleton<IClaudeConnectionStore>(new ClaudeSettingsTests.MemoryStore(tests))
                .AddSingleton<IRecordingRepository>(new MemoryRecordings())));
        return (host, tests);
    }

    private static async Task<HttpClient> Client(WebApplicationFactory<Program> host, string? userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        if (userId is not null) await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    [Theory]
    [InlineData("speech", ConnectionService.Speech)]
    [InlineData("claude", ConnectionService.Claude)]
    public async Task Post_gives_202_and_get_shows_the_test_without_a_secret(string name, ConnectionService service)
    {
        var (host, tests) = Host();
        using var _ = host;
        var client = await Client(host, "1");
        var url = $"/api/settings/{name}";

        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"{url}/test", null)).StatusCode);
        await (name == "speech" ? client.PutAsJsonAsync(url, SpeechBody) : client.PutAsJsonAsync(url, new { token = Token }));
        Assert.Equal(JsonValueKind.Null, (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("test").ValueKind);

        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"{url}/test", null)).StatusCode);
        Assert.Equal("pending", (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("test").GetProperty("status").GetString());
        var lease = (await tests.Lease(TimeSpan.FromMinutes(2), default))!;
        Assert.Equal(service, lease.Service);
        Assert.Equal("running", (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("test").GetProperty("status").GetString());
        await tests.Finish(lease, $"{name}-auth", default);

        var text = await (await client.GetAsync(url)).Content.ReadAsStringAsync();
        Console.WriteLine($"GET {url}: {text}");
        var test = JsonDocument.Parse(text).RootElement.GetProperty("test");
        Assert.Equal(("failed", $"{name}-auth"), (test.GetProperty("status").GetString(), test.GetProperty("reason").GetString()));
        Assert.Equal(JsonValueKind.String, test.GetProperty("finishedAt").ValueKind);
        Assert.DoesNotContain(name == "speech" ? Key : Token, text);
    }

    [Theory]
    [InlineData("speech")]
    [InlineData("claude")]
    public async Task Post_without_a_login_is_401_and_another_tenant_gets_409(string name)
    {
        var (host, _) = Host();
        using var _h = host;
        var one = await Client(host, "1");
        await (name == "speech" ? one.PutAsJsonAsync("/api/settings/speech", SpeechBody) : one.PutAsJsonAsync("/api/settings/claude", new { token = Token }));

        Assert.Equal(HttpStatusCode.Unauthorized, (await (await Client(host, null)).PostAsync($"/api/settings/{name}/test", null)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await (await Client(host, "2")).PostAsync($"/api/settings/{name}/test", null)).StatusCode);
    }
}
