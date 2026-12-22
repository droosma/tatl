using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using System.Net;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Xunit.Abstractions;

namespace Tatl.Host.Tests;

public sealed class ClientTelemetryTests : IDisposable
{
    private sealed class CaptureLogs : ILoggerProvider, ILogger
    {
        public ConcurrentBag<string> Lines { get; } = [];
        public ILogger CreateLogger(string categoryName) => categoryName == "Tatl.Client" ? this : Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance;
        public void Dispose() { }
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) => Lines.Add(formatter(state, exception));
    }

    private readonly ITestOutputHelper output;
    private readonly CaptureLogs logs = new();
    private readonly ConcurrentBag<(string Name, string Tag, long Value)> measures = [];
    private readonly MeterListener listener = new();
    // Frozen, so the rate limit window never rolls over unless a test advances it.
    private readonly FakeTimeProvider time = new(DateTimeOffset.UtcNow);
    private readonly WebApplicationFactory<Program> host;

    public ClientTelemetryTests(ITestOutputHelper output)
    {
        this.output = output;
        listener.InstrumentPublished = (i, l) => { if (i.Meter.Name == "Tatl" && i.Name.StartsWith("tatl.client.")) l.EnableMeasurementEvents(i); };
        listener.SetMeasurementEventCallback<long>((i, v, tags, _) => measures.Add((i.Name, string.Join(",", tags.ToArray().Select(t => $"{t.Key}={t.Value}")), v)));
        listener.Start();
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2, github:3")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureLogging(l => l.AddProvider(logs))
            .ConfigureTestServices(s => s.AddSingleton<TimeProvider>(time)));
    }

    public void Dispose() { listener.Dispose(); host.Dispose(); }

    private async Task<HttpClient> SignedIn(int user = 1)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={user}");
        return client;
    }

    private static StringContent Body(string kind, string message = "boom", string version = "0123456789ab") =>
        new($$"""{"kind":"{{kind}}","message":"{{message}}","source":"/lib/x.js","line":3,"version":"{{version}}"}""", Encoding.UTF8, "application/json");

    [Fact]
    public async Task Unauthenticated_post_is_401()
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsync("/api/telemetry/client", Body("error"))).StatusCode);
    }

    [Fact]
    public async Task Body_over_2_KB_is_413()
    {
        var response = await (await SignedIn()).PostAsync("/api/telemetry/client", Body("error", new string('x', 2100)));
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
    }

    [Fact]
    public async Task Unknown_kind_is_400()
    {
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn()).PostAsync("/api/telemetry/client", Body("page_text"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn()).PostAsync("/api/telemetry/client", Body("error", version: "<script>"))).StatusCode);
    }

    [Fact]
    public async Task Valid_post_counts_the_error_and_logs_the_message()
    {
        var response = await (await SignedIn()).PostAsync("/api/telemetry/client", Body("rejection", "boom"));
        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Contains(measures, m => m is { Name: "tatl.client.errors", Tag: "kind=rejection", Value: 1 });
        Assert.Contains(logs.Lines, l => l.Contains("boom") && l.Contains("0123456789ab"));
        output.WriteLine($"counter: {string.Join("; ", measures.Select(m => $"{m.Name}[{m.Tag}]+{m.Value}"))}");
        output.WriteLine($"log: {logs.Lines.First()}");
    }

    [Fact]
    public async Task Start_counts_a_session_by_version()
    {
        Assert.Equal(HttpStatusCode.NoContent, (await (await SignedIn()).PostAsync("/api/telemetry/client", Body("start", ""))).StatusCode);
        Assert.Contains(measures, m => m is { Name: "tatl.client.sessions", Tag: "version=0123456789ab", Value: 1 });
        Assert.DoesNotContain(measures, m => m.Name == "tatl.client.errors");
    }

    private static async Task<HttpStatusCode> Post31Times(HttpClient client)
    {
        HttpStatusCode last = default;
        for (var i = 0; i < 31; i++) last = (await client.PostAsync("/api/telemetry/client", Body("error"))).StatusCode;
        return last;
    }

    // The window is per user and static, so each of these tests uses a user that no other test uses.
    [Fact]
    public async Task More_than_30_posts_a_minute_is_429() =>
        Assert.Equal(HttpStatusCode.TooManyRequests, await Post31Times(await SignedIn(2)));

    [Fact]
    public async Task The_rate_limit_resets_after_a_minute()
    {
        var client = await SignedIn(3);
        Assert.Equal(HttpStatusCode.TooManyRequests, await Post31Times(client));
        time.Advance(TimeSpan.FromSeconds(60));
        Assert.Equal(HttpStatusCode.NoContent, (await client.PostAsync("/api/telemetry/client", Body("error"))).StatusCode);
    }
}
