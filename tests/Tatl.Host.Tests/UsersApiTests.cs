using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class UsersApiTests(Xunit.Abstractions.ITestOutputHelper output)
{
    /// <summary>Stands in for api.github.com.</summary>
    private sealed class FakeGitHub : HttpMessageHandler
    {
        public List<HttpRequestMessage> Calls { get; } = [];
        public Func<HttpRequestMessage, HttpResponseMessage> Answer = _ => Account(42, "Grace", "Grace H");

        public static HttpResponseMessage Account(long id, string login, string? name, string type = "User") =>
            new(HttpStatusCode.OK) { Content = JsonContent.Create(new { id, login, name, type }) };

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls.Add(request);
            return Task.FromResult(Answer(request));
        }
    }

    private sealed class Logs : ILoggerProvider, ILogger
    {
        public List<string> Lines { get; } = [];
        public ILogger CreateLogger(string categoryName) => this;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            lock (Lines) Lines.Add(formatter(state, exception));
        }
        public void Dispose() { }
    }

    private readonly FakeGitHub gitHub = new();
    private readonly Logs logs = new();
    private readonly MemoryUsers users = new();

    private static AppUser User(string id, UserRole role = UserRole.User, UserStatus status = UserStatus.Active) =>
        new("github", id, "login" + id, null, role, status, DateTimeOffset.UnixEpoch);

    private WebApplicationFactory<Program> Host(params AppUser[] rows)
    {
        users.Rows.AddRange(rows.Length > 0 ? rows : [User("1", UserRole.Admin), User("2")]);
        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureLogging(l => l.AddProvider(logs))
            .ConfigureServices(s =>
            {
                s.AddSingleton<IUserStore>(users);
                s.AddHttpClient<IGitHubUsers, GitHubUsers>().ConfigurePrimaryHttpMessageHandler(() => gitHub);
            }));
    }

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}&userDetails=login{userId}");
        return client;
    }

    private async Task<(HttpStatusCode Status, JsonElement Body)> Send(HttpClient client, HttpMethod method, string path, object? body = null)
    {
        using var request = new HttpRequestMessage(method, path) { Content = body is null ? null : JsonContent.Create(body) };
        var response = await client.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        output.WriteLine($"{method} {path} {JsonSerializer.Serialize(body)} -> {(int)response.StatusCode} {text}");
        return (response.StatusCode, text.StartsWith('{') || text.StartsWith('[') ? JsonSerializer.Deserialize<JsonElement>(text) : default);
    }

    private Task<(HttpStatusCode Status, JsonElement Body)> Add(HttpClient client, string login) => Send(client, HttpMethod.Post, "/api/users", new { login });

    private static string? Text(JsonElement body, string name) => body.GetProperty(name).GetString();

    [Fact]
    public async Task Adding_by_login_stores_the_numeric_id_and_the_person_has_access_at_once()
    {
        using var host = Host();
        var admin = await SignedIn(host, "1");
        var person = await SignedIn(host, "42");
        Assert.Equal(HttpStatusCode.Forbidden, (await person.GetAsync("/api/me")).StatusCode);

        var (status, body) = await Add(admin, "gRACE"); // GitHub gives the login in its own letter case

        Assert.Equal(HttpStatusCode.Created, status);
        Assert.Equal(("42", "Grace", "Grace H", "User", "active"), (Text(body, "id"), Text(body, "login"), Text(body, "name"), Text(body, "role"), Text(body, "status")));
        Assert.False(body.GetProperty("isMe").GetBoolean());
        Assert.Equal(HttpStatusCode.OK, (await person.GetAsync("/api/me")).StatusCode);

        var call = Assert.Single(gitHub.Calls);
        Assert.Equal("https://api.github.com/users/gRACE", call.RequestUri!.AbsoluteUri);
        Assert.Equal(HttpMethod.Get, call.Method);
        Assert.Equal("Tatl", call.Headers.UserAgent.ToString());
        Assert.Null(call.Headers.Authorization);
        Assert.Equal(TimeSpan.FromSeconds(10), host.Services.GetRequiredService<IHttpClientFactory>().CreateClient(nameof(IGitHubUsers)).Timeout);

        Assert.Equal(HttpStatusCode.OK, (await Add(admin, "grace")).Status);
        Assert.Equal(3, users.Rows.Count);

        lock (logs.Lines)
        {
            Assert.Contains("User 1 added user 42.", logs.Lines);
            Assert.DoesNotContain(logs.Lines.Where(l => l.StartsWith("User ") || l.Contains("api.github.com")), l => l.Contains("race"));
        }
    }

    [Fact]
    public async Task Adding_a_blocked_person_lets_them_in_as_user()
    {
        using var host = Host(User("1", UserRole.Admin), User("42", UserRole.Admin, UserStatus.Blocked));
        var admin = await SignedIn(host, "1");

        var (status, body) = await Add(admin, "grace");

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(("User", "active"), (Text(body, "role"), Text(body, "status")));
        Assert.Equal(HttpStatusCode.OK, (await (await SignedIn(host, "42")).GetAsync("/api/me")).StatusCode);
    }

    [Theory]
    [InlineData("missing", HttpStatusCode.NotFound, "not-found")]
    [InlineData("organization", HttpStatusCode.NotFound, "not-found")]
    [InlineData("limit", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    [InlineData("too-many", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    [InlineData("server-error", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    [InlineData("redirect", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    [InlineData("no-connection", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    [InlineData("timeout", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    [InlineData("not-json", HttpStatusCode.ServiceUnavailable, "github-unavailable")]
    public async Task A_lookup_that_gives_no_user_has_a_reason_and_changes_nothing(string github, HttpStatusCode expected, string reason)
    {
        gitHub.Answer = _ => github switch
        {
            "missing" => new(HttpStatusCode.NotFound),
            "organization" => FakeGitHub.Account(7, "acme", null, "Organization"),
            "limit" => new(HttpStatusCode.Forbidden),
            "too-many" => new(HttpStatusCode.TooManyRequests),
            "server-error" => new(HttpStatusCode.InternalServerError),
            "redirect" => new(HttpStatusCode.MovedPermanently),
            "no-connection" => throw new HttpRequestException("no route"),
            "timeout" => throw new TaskCanceledException("timeout"),
            _ => new(HttpStatusCode.OK) { Content = new StringContent("<html>", Encoding.UTF8, "application/json") },
        };
        using var host = Host();
        var admin = await SignedIn(host, "1");

        var (status, body) = await Add(admin, "acme");

        Assert.Equal(expected, status);
        Assert.Equal(reason, Text(body, "reason"));
        Assert.Equal(["1", "2"], users.Rows.Select(u => u.UserId));
    }

    [Theory]
    [InlineData("")]
    [InlineData("-ada")]
    [InlineData("ada\n")]
    [InlineData("../orgs/acme")]
    [InlineData("ada?x=1")]
    [InlineData("a234567890123456789012345678901234567890")]
    public async Task A_bad_login_is_not_found_without_a_call(string login)
    {
        using var host = Host();

        var (status, body) = await Add(await SignedIn(host, "1"), login);

        Assert.Equal(HttpStatusCode.NotFound, status);
        Assert.Equal("not-found", Text(body, "reason"));
        Assert.Empty(gitHub.Calls);
    }

    [Fact]
    public async Task The_list_has_the_active_and_blocked_people()
    {
        using var host = Host(User("1", UserRole.Admin), User("2", status: UserStatus.Blocked),
            User("3", status: UserStatus.Requested), User("4", status: UserStatus.Declined));

        var (status, body) = await Send(await SignedIn(host, "1"), HttpMethod.Get, "/api/users");

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal([("github", "1", "Admin", "active", true), ("github", "2", "User", "blocked", false)],
            body.EnumerateArray().Select(u => (Text(u, "provider")!, Text(u, "id")!, Text(u, "role")!, Text(u, "status")!, u.GetProperty("isMe").GetBoolean())));
    }

    [Fact]
    public async Task A_change_takes_effect_at_once()
    {
        using var host = Host();
        var admin = await SignedIn(host, "1");
        var person = await SignedIn(host, "2");

        var blocked = await Send(admin, HttpMethod.Patch, "/api/users/github/2", new { status = "blocked" });
        Assert.Equal((HttpStatusCode.OK, "blocked"), (blocked.Status, Text(blocked.Body, "status")));
        Assert.Equal(HttpStatusCode.Forbidden, (await person.GetAsync("/api/me")).StatusCode);

        Assert.Equal(HttpStatusCode.OK, (await Send(admin, HttpMethod.Patch, "/api/users/github/2", new { status = "active" })).Status);
        var promoted = await Send(admin, HttpMethod.Patch, "/api/users/github/2", new { role = "admin" });
        Assert.Equal((HttpStatusCode.OK, "Admin"), (promoted.Status, Text(promoted.Body, "role")));
        Assert.Equal(HttpStatusCode.OK, (await person.GetAsync("/api/users")).StatusCode);
    }

    [Theory]
    [InlineData("role", "user")]
    [InlineData("status", "blocked")]
    public async Task The_last_active_admin_stays(string field, string value)
    {
        // A blocked admin does not count.
        using var host = Host(User("1", UserRole.Admin), User("2", UserRole.Admin, UserStatus.Blocked));
        var admin = await SignedIn(host, "1");

        var (status, body) = await Send(admin, HttpMethod.Patch, "/api/users/github/1", new Dictionary<string, string> { [field] = value });

        Assert.Equal(HttpStatusCode.Conflict, status);
        Assert.Equal("last-admin", Text(body, "reason"));
        Assert.Equal((UserRole.Admin, UserStatus.Active), (users.Rows[0].Role, users.Rows[0].Status));
        Assert.Equal(HttpStatusCode.OK, (await admin.GetAsync("/api/users")).StatusCode);
    }

    [Fact]
    public async Task An_admin_removes_themselves_while_another_admin_exists()
    {
        using var host = Host(User("1", UserRole.Admin), User("2", UserRole.Admin));
        var admin = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.OK, (await Send(admin, HttpMethod.Patch, "/api/users/github/1", new { status = "blocked" })).Status);

        Assert.Equal(HttpStatusCode.Forbidden, (await admin.GetAsync("/api/users")).StatusCode);
    }

    [Theory]
    [InlineData("""{}""", "github/2", HttpStatusCode.BadRequest)]
    [InlineData("""{"role":"owner"}""", "github/2", HttpStatusCode.BadRequest)]
    [InlineData("""{"role":"1"}""", "github/2", HttpStatusCode.BadRequest)]
    [InlineData("""{"status":"declined"}""", "github/2", HttpStatusCode.BadRequest)]
    [InlineData("""{"role":"admin","status":"active"}""", "github/2", HttpStatusCode.BadRequest)]
    [InlineData("""{"status":"active"}""", "github/9", HttpStatusCode.NotFound)]
    [InlineData("""{"status":"active"}""", "github/3", HttpStatusCode.NotFound)] // a request is not a person
    public async Task A_change_that_is_not_one_of_a_person_changes_nothing(string json, string person, HttpStatusCode expected)
    {
        using var host = Host(User("1", UserRole.Admin), User("2"), User("3", status: UserStatus.Requested));
        var admin = await SignedIn(host, "1");
        var before = users.Rows.ToList();

        var response = await admin.PatchAsync($"/api/users/{person}", new StringContent(json, Encoding.UTF8, "application/json"));

        Assert.Equal(expected, response.StatusCode);
        Assert.Equal(before, users.Rows);
    }

    [Fact]
    public async Task A_change_that_is_not_json_is_refused()
    {
        using var host = Host();
        var admin = await SignedIn(host, "1");
        var form = new FormUrlEncodedContent(new Dictionary<string, string> { ["login"] = "grace", ["role"] = "admin" });

        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await admin.PostAsync("/api/users", form)).StatusCode);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await admin.PatchAsync("/api/users/github/2", form)).StatusCode);
        Assert.Empty(gitHub.Calls);
    }

    [Theory]
    [InlineData("GET", "/api/users")]
    [InlineData("POST", "/api/users")]
    [InlineData("PATCH", "/api/users/github/1")]
    public async Task A_person_who_is_not_an_admin_gets_403(string method, string path)
    {
        using var host = Host();
        var user = await SignedIn(host, "2");

        var (status, _) = await Send(user, new HttpMethod(method), path, method == "GET" ? null : new { login = "grace", role = "user" });

        Assert.Equal(HttpStatusCode.Forbidden, status);
        Assert.Empty(gitHub.Calls);
        Assert.Equal(["1", "2"], users.Rows.Select(u => u.UserId));
    }
}
