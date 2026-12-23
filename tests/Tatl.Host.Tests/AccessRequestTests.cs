using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class AccessRequestTests(Xunit.Abstractions.ITestOutputHelper output) : IDisposable
{
    private const string Mine = "/api/access-request";
    private const string Open = "/api/access-requests";

    private readonly MemoryUsers users = new();
    private WebApplicationFactory<Program>? host;

    /// <summary>User 1 is the admin. The clock stands still, so only the endpoint itself can make an answer take effect.</summary>
    private WebApplicationFactory<Program> Host => host ??= new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
        .UseEnvironment("Development")
        .UseSetting("Auth:AllowedUsers", "github:1, github:2")
        .UseSetting("Auth:FakeLogin:Enabled", "true")
        .ConfigureServices(s =>
        {
            s.AddSingleton<IUserStore>(users);
            s.AddSingleton<TimeProvider>(new FakeTimeProvider(DateTimeOffset.UtcNow));
        }));

    public void Dispose() => host?.Dispose();

    private HttpClient Client() =>
        Host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private async Task<HttpClient> SignedIn(string userId, string query = "")
    {
        var client = Client();
        await client.GetAsync($"/.auth/login/github?userId={userId}{query}");
        return client;
    }

    private async Task<(HttpStatusCode Status, string Body)> Call(HttpClient client, HttpMethod method, string path, object? body = null)
    {
        using var request = new HttpRequestMessage(method, path) { Content = body is null ? null : JsonContent.Create(body) };
        using var response = await client.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        output.WriteLine($"{method} {path} {(body is null ? "" : JsonSerializer.Serialize(body))} -> {(int)response.StatusCode} {text}");
        return (response.StatusCode, text);
    }

    private static readonly (HttpStatusCode, string) None = (HttpStatusCode.OK, """{"state":"none"}""");
    private static readonly (HttpStatusCode, string) Asked = (HttpStatusCode.OK, """{"state":"asked"}""");

    private static AppUser Row(string id, UserStatus status) =>
        new("github", id, null, null, UserRole.User, status, DateTimeOffset.UnixEpoch);

    [Fact]
    public async Task A_person_asks_once_for_the_own_account_of_the_login()
    {
        var eve = await SignedIn("9", "&userDetails=eve&displayName=Eve%20E");

        Assert.Equal(None, await Call(eve, HttpMethod.Get, Mine));
        Assert.Equal(Asked, await Call(eve, HttpMethod.Post, Mine, new { provider = "github", userId = "8", login = "mallory", role = "Admin" }));
        Assert.Equal(Asked, await Call(eve, HttpMethod.Post, Mine));
        Assert.Equal(Asked, await Call(eve, HttpMethod.Get, Mine));

        var row = Assert.Single(users.Rows, u => u.Status != UserStatus.Active);
        Assert.Equal(("github", "9", "eve", "Eve E", UserRole.User, UserStatus.Requested),
            (row.Provider, row.UserId, row.Login, row.DisplayName, row.Role, row.Status));
        Assert.Equal(HttpStatusCode.Forbidden, (await Call(eve, HttpMethod.Get, "/api/me")).Status);
    }

    [Fact]
    public async Task Without_a_login_every_call_is_401()
    {
        var anonymous = Client();

        Assert.Equal(HttpStatusCode.Unauthorized, (await Call(anonymous, HttpMethod.Get, Mine)).Status);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Call(anonymous, HttpMethod.Post, Mine)).Status);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Call(anonymous, HttpMethod.Get, Open)).Status);
        Assert.Equal(HttpStatusCode.Unauthorized, (await Call(anonymous, HttpMethod.Post, Open + "/github/9", new { add = true })).Status);
    }

    [Fact]
    public async Task A_person_with_access_gets_409()
    {
        var user = await SignedIn("2");

        Assert.Equal(HttpStatusCode.Conflict, (await Call(user, HttpMethod.Get, Mine)).Status);
        Assert.Equal(HttpStatusCode.Conflict, (await Call(user, HttpMethod.Post, Mine)).Status);
    }

    [Fact]
    public async Task A_blocked_person_sees_blocked_and_can_ask_nothing()
    {
        var blocked = await SignedIn("9");
        users.Rows.Add(Row("9", UserStatus.Blocked));

        Assert.Equal((HttpStatusCode.OK, """{"state":"blocked"}"""), await Call(blocked, HttpMethod.Get, Mine));
        Assert.Equal(HttpStatusCode.Forbidden, (await Call(blocked, HttpMethod.Post, Mine)).Status);
        Assert.Equal(UserStatus.Blocked, users.Rows.Single(u => u.UserId == "9").Status);
    }

    [Fact]
    public async Task A_declined_person_sees_asked_and_gives_no_new_request()
    {
        var admin = await SignedIn("1");
        var eve = await SignedIn("9");
        await Call(eve, HttpMethod.Post, Mine);

        Assert.Equal(HttpStatusCode.NoContent, (await Call(admin, HttpMethod.Post, Open + "/github/9", new { add = false })).Status);

        Assert.Equal(Asked, await Call(eve, HttpMethod.Get, Mine));
        Assert.Equal(Asked, await Call(eve, HttpMethod.Post, Mine));
        Assert.Equal((HttpStatusCode.OK, "[]"), await Call(admin, HttpMethod.Get, Open));
        Assert.Equal(UserStatus.Declined, users.Rows.Single(u => u.UserId == "9").Status);
        Assert.Equal(HttpStatusCode.Forbidden, (await Call(eve, HttpMethod.Get, "/api/me")).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Call(admin, HttpMethod.Post, Open + "/github/9", new { add = true })).Status);
    }

    [Fact]
    public async Task An_admin_sees_the_open_requests_and_Add_gives_access_at_once()
    {
        var admin = await SignedIn("1");
        var eve = await SignedIn("9", "&userDetails=eve&displayName=Eve%20E");
        await Call(eve, HttpMethod.Post, Mine);

        var list = await Call(admin, HttpMethod.Get, Open);
        var item = Assert.Single(JsonSerializer.Deserialize<JsonElement>(list.Body).EnumerateArray());
        Assert.Equal(("github", "9", "eve", "Eve E"), (item.GetProperty("provider").GetString(), item.GetProperty("id").GetString(),
            item.GetProperty("login").GetString(), item.GetProperty("name").GetString()));
        Assert.Equal(users.Rows.Single(u => u.UserId == "9").CreatedAt, item.GetProperty("date").GetDateTimeOffset());

        Assert.Equal(HttpStatusCode.NoContent, (await Call(admin, HttpMethod.Post, Open + "/github/9", new { add = true })).Status);

        Assert.Equal(HttpStatusCode.OK, (await Call(eve, HttpMethod.Get, "/api/me")).Status);
        Assert.Equal(UserRole.User, users.Rows.Single(u => u.UserId == "9").Role);
        Assert.Equal((HttpStatusCode.OK, "[]"), await Call(admin, HttpMethod.Get, Open));
    }

    [Fact]
    public async Task A_user_and_a_person_without_access_cannot_see_or_answer_requests()
    {
        var user = await SignedIn("2");
        var eve = await SignedIn("9");
        await Call(eve, HttpMethod.Post, Mine);

        foreach (var client in new[] { user, eve })
        {
            Assert.Equal(HttpStatusCode.Forbidden, (await Call(client, HttpMethod.Get, Open)).Status);
            Assert.Equal(HttpStatusCode.Forbidden, (await Call(client, HttpMethod.Post, Open + "/github/9", new { add = true })).Status);
        }

        Assert.Equal(UserStatus.Requested, users.Rows.Single(u => u.UserId == "9").Status);
    }

    [Fact]
    public async Task An_answer_needs_add_and_an_open_request()
    {
        var admin = await SignedIn("1");
        await Call(await SignedIn("9"), HttpMethod.Post, Mine);

        Assert.Equal(HttpStatusCode.BadRequest, (await Call(admin, HttpMethod.Post, Open + "/github/9", new { })).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Call(admin, HttpMethod.Post, Open + "/github/8", new { add = true })).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Call(admin, HttpMethod.Post, Open + "/github/2", new { add = false })).Status);
        Assert.Equal([UserStatus.Active, UserStatus.Active, UserStatus.Requested], users.Rows.Select(u => u.Status));
    }

    [Fact]
    public async Task The_51st_open_request_gets_503_too_many()
    {
        var eve = await SignedIn("9");
        users.Rows.AddRange(Enumerable.Range(100, TatlAccessRequests.MaxOpen - 1).Select(i => Row($"{i}", UserStatus.Requested)));

        Assert.Equal(Asked, await Call(await SignedIn("8"), HttpMethod.Post, Mine));
        Assert.Equal((HttpStatusCode.ServiceUnavailable, """{"reason":"too-many"}"""), await Call(eve, HttpMethod.Post, Mine));
        Assert.Equal(None, await Call(eve, HttpMethod.Get, Mine));
    }

    [Fact]
    public async Task The_sixth_call_in_a_minute_of_one_person_gets_429()
    {
        var eve = await SignedIn("9");
        for (var i = 0; i < TatlAccessRequests.CallsPerMinute; i++)
        {
            Assert.Equal(HttpStatusCode.OK, (await Call(eve, i == 0 ? HttpMethod.Post : HttpMethod.Get, Mine)).Status);
        }

        Assert.Equal(HttpStatusCode.TooManyRequests, (await Call(eve, HttpMethod.Get, Mine)).Status);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await Call(eve, HttpMethod.Post, Mine)).Status);
        Assert.Equal(None, await Call(await SignedIn("8"), HttpMethod.Get, Mine));
    }
}
