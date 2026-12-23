using Microsoft.AspNetCore.Hosting;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Tatl.Core;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

public class SpeechSettingsTests
{
    private const string Key = "0123456789abcdefABCD";
    private const string Endpoint = "https://mine.cognitiveservices.azure.com/";

    internal sealed class MemoryStore(InMemoryConnectionTests tests) : ISpeechConnectionStore
    {
        private readonly ConcurrentDictionary<TenantId, (Uri Endpoint, string Key, DateTimeOffset At)> rows = new();

        public Task Save(TenantId tenant, Uri endpoint, string plainKey, CancellationToken ct)
        {
            rows[tenant] = (endpoint, plainKey, DateTimeOffset.UtcNow);
            tests.Remove(tenant, ConnectionService.Speech);
            return Task.CompletedTask;
        }

        public Task<SpeechConnection?> Get(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(rows.TryGetValue(tenant, out var r) ? new SpeechConnection(tenant, r.Endpoint, r.Key[^4..], r.At) : null);

        public Task<string?> UnprotectKey(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(rows.TryGetValue(tenant, out var r) ? r.Key : null);

        public Task Delete(TenantId tenant, CancellationToken ct)
        {
            rows.TryRemove(tenant, out _);
            tests.Remove(tenant, ConnectionService.Speech);
            return Task.CompletedTask;
        }
    }

    private sealed class CaptureLogs : ILoggerProvider, ILogger
    {
        public ConcurrentBag<string> Lines { get; } = [];
        public ILogger CreateLogger(string categoryName) => this;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception) + exception);
    }

    private static (WebApplicationFactory<Program> Host, CaptureLogs Logs) Host()
    {
        var logs = new CaptureLogs();
        var tests = new InMemoryConnectionTests();
        var store = new MemoryStore(tests);
        var host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureLogging(l => l.AddProvider(logs))
            .ConfigureServices(s => s.AddSingleton<ISpeechConnectionStore>(store).AddSingleton<IConnectionTests>(tests)));
        return (host, logs);
    }

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    [Fact]
    public async Task Put_valid_value_then_get_shows_last4_and_never_the_key()
    {
        var (host, logs) = Host();
        using var _ = host;
        var client = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/settings/speech")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync("/api/settings/speech", new { endpoint = Endpoint, key = Key })).StatusCode);

        var text = await (await client.GetAsync("/api/settings/speech")).Content.ReadAsStringAsync();
        Assert.DoesNotContain(Key, text);
        var body = JsonDocument.Parse(text).RootElement;
        Assert.Equal("ABCD", body.GetProperty("keyLast4").GetString());
        Assert.Equal(Endpoint, body.GetProperty("endpoint").GetString());
        Assert.DoesNotContain(logs.Lines, l => l.Contains(Key));
    }

    [Theory]
    [InlineData("http://mine.cognitiveservices.azure.com/", Key)]
    [InlineData("https://evil.example.com/", Key)]
    [InlineData("https://evilcognitiveservices.azure.com/", Key)]
    [InlineData("https://mine.cognitiveservices.azure.com/path", Key)]
    [InlineData("https://mine.cognitiveservices.azure.com/?a=1", Key)]
    [InlineData("https://mine.cognitiveservices.azure.com/#f", Key)]
    [InlineData("https://u:p@mine.cognitiveservices.azure.com/", Key)]
    [InlineData("https://mine.cognitiveservices.azure.com:8443/", Key)]
    [InlineData(Endpoint, "")]
    [InlineData(Endpoint, "short")]
    [InlineData(Endpoint, "0123456789 abcdefABCD")]
    public async Task Put_invalid_value_is_400(string endpoint, string key)
    {
        var (host, _) = Host();
        using var _h = host;
        var client = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync("/api/settings/speech", new { endpoint, key })).StatusCode);
    }

    [Fact]
    public async Task Endpoint_without_trailing_slash_is_stored_with_one()
    {
        var (host, _) = Host();
        using var _h = host;
        var client = await SignedIn(host, "1");
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync("/api/settings/speech", new { endpoint = "https://mine.cognitiveservices.azure.com", key = Key })).StatusCode);
        var body = await client.GetFromJsonAsync<JsonElement>("/api/settings/speech");
        Assert.Equal(Endpoint, body.GetProperty("endpoint").GetString());
    }

    [Fact]
    public async Task Other_tenant_gets_404_and_delete_removes_the_value()
    {
        var (host, _) = Host();
        using var _h = host;
        var one = await SignedIn(host, "1");
        var two = await SignedIn(host, "2");
        await one.PutAsJsonAsync("/api/settings/speech", new { endpoint = Endpoint, key = Key });

        Assert.Equal(HttpStatusCode.NotFound, (await two.GetAsync("/api/settings/speech")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await one.DeleteAsync("/api/settings/speech")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await one.GetAsync("/api/settings/speech")).StatusCode);
    }
}
