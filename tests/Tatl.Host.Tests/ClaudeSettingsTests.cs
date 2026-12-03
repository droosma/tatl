using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class ClaudeSettingsTests
{
    private const string Token = "sk-ant-oat01-0123456789abcdefWXYZ";

    private sealed class MemoryStore : IClaudeConnectionStore
    {
        public ConcurrentDictionary<TenantId, (string Token, string Model, DateTimeOffset At)> Rows { get; } = new();

        public Task Save(TenantId tenant, string? plainToken, string model, CancellationToken ct)
        {
            var old = Rows.TryGetValue(tenant, out var r) ? r : default;
            Rows[tenant] = plainToken is null ? (old.Token, model, old.At) : (plainToken, model, DateTimeOffset.UtcNow);
            return Task.CompletedTask;
        }

        public Task<ClaudeConnection?> Get(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(Rows.TryGetValue(tenant, out var r) ? new ClaudeConnection(tenant, r.Token[^4..], r.Model, r.At) : null);

        public Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(Rows.TryGetValue(tenant, out var r) ? r.Token : null);

        public Task Delete(TenantId tenant, CancellationToken ct)
        {
            Rows.TryRemove(tenant, out _);
            return Task.CompletedTask;
        }
    }

    private static (WebApplicationFactory<Program> Host, MemoryStore Store, MemoryRecordings Recordings) Host()
    {
        var store = new MemoryStore();
        var recordings = new MemoryRecordings { RequeueCount = 2 };
        var host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(s =>
            {
                s.AddSingleton<IClaudeConnectionStore>(store);
                s.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
            }));
        return (host, store, recordings);
    }

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private static readonly TenantId One = new("github", "1");

    [Fact]
    public async Task Get_with_nothing_stored_is_404()
    {
        var (host, _, _) = Host();
        using var _h = host;
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn(host, "1")).GetAsync("/api/settings/claude")).StatusCode);
    }

    [Fact]
    public async Task Put_token_without_model_uses_haiku_and_requeues_once_for_the_caller()
    {
        var (host, store, recordings) = Host();
        using var _h = host;
        var client = await SignedIn(host, "1");

        var response = await client.PutAsJsonAsync("/api/settings/claude", new { token = Token });

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(2, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("requeued").GetInt32());
        Assert.Equal("haiku", store.Rows[One].Model);
        Assert.Equal([One], recordings.Requeued);
    }

    [Theory]
    [InlineData("--tools=x")]
    [InlineData("Haiku")]
    [InlineData("")]
    public async Task Put_invalid_model_is_400_and_stores_nothing(string model)
    {
        var (host, store, recordings) = Host();
        using var _h = host;
        var client = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync("/api/settings/claude", new { token = Token, model })).StatusCode);
        Assert.Empty(store.Rows);
        Assert.Empty(recordings.Requeued);
    }

    [Theory]
    [InlineData("short")]
    [InlineData("has a space in it 0123456789")]
    public async Task Put_invalid_token_is_400(string token)
    {
        var (host, store, _) = Host();
        using var _h = host;
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn(host, "1")).PutAsJsonAsync("/api/settings/claude", new { token })).StatusCode);
        Assert.Empty(store.Rows);
    }

    [Fact]
    public async Task Put_only_model_without_stored_token_is_400()
    {
        var (host, store, _) = Host();
        using var _h = host;
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn(host, "1")).PutAsJsonAsync("/api/settings/claude", new { model = "sonnet" })).StatusCode);
        Assert.Empty(store.Rows);
    }

    [Fact]
    public async Task Put_only_model_with_stored_token_keeps_the_token()
    {
        var (host, store, _) = Host();
        using var _h = host;
        var client = await SignedIn(host, "1");
        await client.PutAsJsonAsync("/api/settings/claude", new { token = Token });

        Assert.Equal(HttpStatusCode.OK, (await client.PutAsJsonAsync("/api/settings/claude", new { model = "sonnet" })).StatusCode);
        Assert.Equal(Token, store.Rows[One].Token);
        Assert.Equal("sonnet", store.Rows[One].Model);
    }

    [Fact]
    public async Task Get_after_save_shows_last4_model_and_expiry_but_never_the_token()
    {
        var (host, _, _) = Host();
        using var _h = host;
        var client = await SignedIn(host, "1");
        await client.PutAsJsonAsync("/api/settings/claude", new { token = Token });

        var text = await (await client.GetAsync("/api/settings/claude")).Content.ReadAsStringAsync();
        Assert.DoesNotContain(Token, text);
        var body = JsonDocument.Parse(text).RootElement;
        Assert.Equal("WXYZ", body.GetProperty("tokenLast4").GetString());
        Assert.Equal("haiku", body.GetProperty("model").GetString());
        Assert.Equal(body.GetProperty("savedAt").GetDateTimeOffset().AddYears(1), body.GetProperty("expiresAbout").GetDateTimeOffset());
        Assert.False(body.TryGetProperty("token", out _));
    }

    [Fact]
    public async Task Delete_removes_the_row_and_other_tenants_see_nothing()
    {
        var (host, _, _) = Host();
        using var _h = host;
        var one = await SignedIn(host, "1");
        var two = await SignedIn(host, "2");
        await one.PutAsJsonAsync("/api/settings/claude", new { token = Token });

        Assert.Equal(HttpStatusCode.NotFound, (await two.GetAsync("/api/settings/claude")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await one.DeleteAsync("/api/settings/claude")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await one.GetAsync("/api/settings/claude")).StatusCode);
    }

    [Fact]
    public async Task Not_signed_in_is_401_and_not_allowed_is_403()
    {
        var (host, _, _) = Host();
        using var _h = host;
        var anonymous = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await anonymous.GetAsync("/api/settings/claude")).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await (await SignedIn(host, "99")).GetAsync("/api/settings/claude")).StatusCode);
    }
}
