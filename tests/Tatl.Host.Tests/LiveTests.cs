using Microsoft.AspNetCore.Hosting;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class LiveTests : IDisposable
{
    private readonly MemoryRecordings recordings = new();
    private readonly MemoryUsers users = new();
    private readonly WebApplicationFactory<Program> host;
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(15);

    public LiveTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.AddSingleton<IUserStore>(users);
            }));

    public void Dispose() => host.Dispose();

    private async Task<string> Cookie(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        var response = await client.GetAsync($"/.auth/login/github?userId={userId}");
        return string.Join("; ", response.Headers.GetValues("Set-Cookie").Select(c => c.Split(';')[0]));
    }

    private async Task<WebSocket> Connect(string? cookie, string? origin = null)
    {
        var client = host.Server.CreateWebSocketClient();
        client.ConfigureRequest = r =>
        {
            if (cookie is not null) r.Headers["Cookie"] = cookie;
            if (origin is not null) r.Headers["Origin"] = origin;
        };
        return await client.ConnectAsync(new Uri("wss://localhost/api/live"), CancellationToken.None);
    }

    private Recording Add(string user)
    {
        var r = new Recording(Guid.NewGuid(), new TenantId("github", user), "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [],
            "nl-NL", RecordingState.Queued, null);
        recordings.Items[r.Id] = r;
        return r;
    }

    private static async Task<JsonElement> Next(WebSocket socket, CancellationToken ct)
    {
        var buffer = new byte[1024];
        var result = await socket.ReceiveAsync(buffer, ct);
        return JsonSerializer.Deserialize<JsonElement>(Encoding.UTF8.GetString(buffer, 0, result.Count));
    }

    /// <summary>Flips the state until the cancellation, so a change always lands after the baseline read.</summary>
    private static async Task Flip(Func<Recording> get, MemoryRecordings repo, CancellationToken ct)
    {
        var states = new[] { RecordingState.Transcribing, RecordingState.Correcting };
        for (var i = 0; !ct.IsCancellationRequested; i++)
        {
            repo.Items[get().Id] = get() with { State = states[i % 2] };
            await Task.Delay(300, CancellationToken.None);
        }
    }

    [Fact]
    public async Task Signed_in_caller_gets_a_message_after_a_state_change()
    {
        var r = Add("1");
        using var socket = await Connect(await Cookie("1"));
        using var cts = new CancellationTokenSource(Wait);
        var flip = Flip(() => recordings.Items[r.Id], recordings, cts.Token);
        var message = await Next(socket, cts.Token);
        cts.Cancel();
        await flip;
        Assert.Equal("state", message.GetProperty("type").GetString());
        Assert.Equal(r.Id, message.GetProperty("id").GetGuid());
        var state = Enum.Parse<RecordingState>(message.GetProperty("state").GetString()!);
        Assert.Equal(RecordingSteps.Of(state), message.GetProperty("step").GetInt32());
    }

    [Fact]
    public async Task A_tenant_gets_no_message_for_another_tenants_recording()
    {
        var mine = Add("1");
        var theirs = Add("2");
        using var socket = await Connect(await Cookie("1"));
        using var cts = new CancellationTokenSource(Wait);
        var flipTheirs = Flip(() => recordings.Items[theirs.Id], recordings, cts.Token);
        await Task.Delay(TimeSpan.FromSeconds(3));
        var flipMine = Flip(() => recordings.Items[mine.Id], recordings, cts.Token);
        var message = await Next(socket, cts.Token);
        cts.Cancel();
        await Task.WhenAll(flipTheirs, flipMine);
        Assert.Equal(mine.Id, message.GetProperty("id").GetGuid());
    }

    [Fact]
    public async Task Signed_out_is_401()
    {
        var e = await Assert.ThrowsAnyAsync<Exception>(() => Connect(null));
        Assert.Contains("401", e.ToString());
    }

    [Fact]
    public async Task Wrong_origin_is_403()
    {
        var e = await Assert.ThrowsAnyAsync<Exception>(async () => await Connect(await Cookie("1"), "https://evil.example"));
        Assert.Contains("403", e.ToString());
    }

    [Fact]
    public async Task Plain_get_is_400()
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync("/.auth/login/github?userId=1");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/live")).StatusCode);
    }

    [Fact]
    public async Task A_block_closes_the_socket_with_1008_and_the_next_request_is_403()
    {
        var cookie = await Cookie("2");
        using var socket = await Connect(cookie);
        using var other = await Connect(await Cookie("1"));
        await users.SetStatus("github", "2", UserStatus.Blocked, default);
        await host.Services.GetRequiredService<UserAccess>().Reload(default);

        using var cts = new CancellationTokenSource(Wait);
        var result = await socket.ReceiveAsync(new byte[16], cts.Token);
        Assert.Equal(WebSocketMessageType.Close, result.MessageType);
        Assert.Equal(WebSocketCloseStatus.PolicyViolation, result.CloseStatus);
        Assert.Equal(WebSocketState.Open, other.State);

        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), HandleCookies = false });
        client.DefaultRequestHeaders.Add("Cookie", cookie);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/me")).StatusCode);
    }

    [Fact]
    public void The_step_table_equals_the_steps_in_status_js()
    {
        var dir = AppContext.BaseDirectory;
        while (!File.Exists(Path.Combine(dir, "web", "lib", "status.js"))) dir = Path.GetDirectoryName(dir) ?? throw new FileNotFoundException("web/lib/status.js");
        var js = File.ReadAllText(Path.Combine(dir, "web", "lib", "status.js"));
        var rows = Regex.Matches(js, @"^\s+(\w+): (?:QUEUED|row\(.*, '(?:work|you|attn|ok|bad)', (\d+|null)(?:, \d+)?\)),$", RegexOptions.Multiline);
        Assert.NotEmpty(rows);
        var fromJs = rows.ToDictionary(m => m.Groups[1].Value, m => m.Groups[2].Success && m.Groups[2].Value != "null" ? int.Parse(m.Groups[2].Value) : m.Value.Contains("QUEUED") ? 1 : (int?)null);
        foreach (var name in Enum.GetNames<RecordingState>())
            Assert.Equal(fromJs[name], RecordingSteps.Of(Enum.Parse<RecordingState>(name)));
        // Uploading exists only in the browser, while the file moves.
        Assert.Equal(["Uploading"], fromJs.Keys.Except(Enum.GetNames<RecordingState>()));
    }
}
