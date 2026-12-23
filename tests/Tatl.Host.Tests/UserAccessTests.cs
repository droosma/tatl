using System.Net;
using System.Text.Json;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class UserAccessTests(Xunit.Abstractions.ITestOutputHelper output)
{
    /// <summary>Puts /test-admin, an endpoint behind the Admin policy, in front of the app.</summary>
    private sealed class AdminEndpoint : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Map("/test-admin", branch =>
            {
                branch.UseRouting();
                branch.UseAuthentication();
                branch.UseAuthorization();
                branch.UseEndpoints(e => e.MapGet("/", () => "ok").RequireAuthorization(TatlAuth.AdminPolicy));
            });
            next(app);
        };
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
        public int Count(string part)
        {
            lock (Lines) return Lines.Count(l => l.Contains(part));
        }
        public void Dispose() { }
    }

    private const string NoEffect = "has no effect";
    private readonly Logs logs = new();

    private WebApplicationFactory<Program> Host(MemoryUsers users, string setting = "github:1, github:2", TimeProvider? time = null) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", setting)
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureLogging(l => l.AddProvider(logs))
            .ConfigureServices(s =>
            {
                s.AddSingleton<IUserStore>(users);
                s.AddSingleton<IStartupFilter, AdminEndpoint>();
                if (time is not null) s.AddSingleton(time);
            }));

    private static HttpClient Client(WebApplicationFactory<Program> host) =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId, string query = "")
    {
        var client = Client(host);
        await client.GetAsync($"/.auth/login/github?userId={userId}{query}");
        return client;
    }

    private static async Task<HttpStatusCode> Status(HttpClient client, string path = "/api/me") => (await client.GetAsync(path)).StatusCode;

    private static AppUser User(string id, UserRole role = UserRole.User, UserStatus status = UserStatus.Active) =>
        new("github", id, null, null, role, status, DateTimeOffset.UnixEpoch);

    [Theory]
    [InlineData("")]
    [InlineData("github:7")]
    [InlineData("github:7, github:8, github:9, github:7")]
    public async Task The_first_start_fills_the_store_from_the_setting(string setting)
    {
        var users = new MemoryUsers();
        using var host = Host(users, setting);
        host.CreateClient();

        var ids = setting.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct().Select(e => e.Split(':')[1]).ToList();
        Assert.Equal(ids, users.Rows.Select(u => u.UserId));
        Assert.Equal(ids.Select((_, i) => i == 0 ? UserRole.Admin : UserRole.User), users.Rows.Select(u => u.Role));
        foreach (var id in ids)
        {
            Assert.Equal(HttpStatusCode.OK, await Status(await SignedIn(host, id)));
        }

        Assert.Equal(HttpStatusCode.Forbidden, await Status(await SignedIn(host, "1")));
        Assert.Equal(ids.Count == 0 ? 0 : 1, logs.Count(NoEffect));
    }

    [Fact]
    public async Task A_later_start_with_another_setting_changes_nothing_and_says_so_once()
    {
        var users = new MemoryUsers();
        using (var first = Host(users, "github:1")) first.CreateClient();
        logs.Lines.Clear();

        using var host = Host(users, "github:2");
        var client = await SignedIn(host, "2");
        await host.Services.GetRequiredService<UserAccess>().Reload(default);

        Assert.Equal(HttpStatusCode.Forbidden, await Status(client));
        Assert.Equal(HttpStatusCode.OK, await Status(await SignedIn(host, "1")));
        Assert.Equal(["1"], users.Rows.Select(u => u.UserId));
        Assert.Equal(1, logs.Count(NoEffect));
    }

    [Fact]
    public async Task An_access_request_from_before_the_first_seed_does_not_keep_the_setting_out()
    {
        var users = new MemoryUsers();
        users.Rows.Add(User("1", UserRole.User, UserStatus.Requested));
        using var host = Host(users);
        var admin = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.OK, await Status(admin, "/test-admin/"));
        Assert.Equal(["1", "2"], users.Rows.Select(u => u.UserId));
    }

    [Theory]
    [InlineData(UserStatus.Requested)]
    [InlineData(UserStatus.Declined)]
    [InlineData(UserStatus.Blocked)]
    public async Task A_status_other_than_active_is_403_also_for_an_admin_row(UserStatus status)
    {
        var users = new MemoryUsers();
        users.Rows.Add(User("1", UserRole.Admin, status));
        using var host = Host(users, setting: "");
        var client = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.Forbidden, await Status(client));
        Assert.Equal(HttpStatusCode.Forbidden, await Status(client, "/test-admin/"));
    }

    [Fact]
    public async Task An_admin_endpoint_takes_an_admin_only_and_me_gives_the_role()
    {
        using var host = Host(new MemoryUsers());
        var admin = await SignedIn(host, "1", "&userDetails=ada");
        var user = await SignedIn(host, "2", "&userDetails=bob");

        Assert.Equal(HttpStatusCode.Unauthorized, await Status(Client(host), "/test-admin/"));
        Assert.Equal(HttpStatusCode.Unauthorized, await Status(Client(host)));
        Assert.Equal(HttpStatusCode.OK, await Status(admin, "/test-admin/"));
        Assert.Equal(HttpStatusCode.Forbidden, await Status(user, "/test-admin/"));
        foreach (var (client, role) in new[] { (admin, "Admin"), (user, "User") })
        {
            var me = await client.GetStringAsync("/api/me");
            output.WriteLine($"GET /api/me -> {me}");
            Assert.Equal(role, JsonSerializer.Deserialize<JsonElement>(me).GetProperty("role").GetString());
        }
    }

    [Fact]
    public async Task A_sign_in_stores_the_names_of_a_known_user_only()
    {
        var users = new MemoryUsers();
        using var host = Host(users, "github:1");
        await SignedIn(host, "1", "&userDetails=ada&displayName=Ada%20L");
        await SignedIn(host, "3", "&userDetails=eve");

        var row = Assert.Single(users.Rows);
        Assert.Equal(("ada", "Ada L"), (row.Login, row.DisplayName));
    }

    [Fact]
    public async Task A_login_name_or_display_name_never_gives_access()
    {
        var users = new MemoryUsers();
        users.Rows.Add(User("1", UserRole.Admin) with { Login = "ada", DisplayName = "Ada" });
        using var host = Host(users);

        Assert.Equal(HttpStatusCode.Forbidden, await Status(await SignedIn(host, "99", "&userDetails=ada&displayName=Ada")));
    }

    [Fact]
    public async Task A_database_that_cannot_be_read_lets_nobody_in_until_a_later_try()
    {
        var users = new MemoryUsers { Down = true };
        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        using var host = Host(users, time: time);
        var client = await SignedIn(host, "1");

        Assert.Equal(HttpStatusCode.Forbidden, await Status(client));

        users.Down = false;

        await BecomesStatus(client, HttpStatusCode.OK, time);
    }

    [Fact]
    public async Task A_change_in_the_store_takes_effect_without_a_reload()
    {
        var users = new MemoryUsers();
        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        using var host = Host(users, time: time);
        var client = await SignedIn(host, "2");
        Assert.Equal(HttpStatusCode.OK, await Status(client));

        await users.SetStatus("github", "2", UserStatus.Blocked, default);

        await BecomesStatus(client, HttpStatusCode.Forbidden, time);
    }

    [Fact]
    public async Task A_database_that_goes_down_after_a_good_load_lets_nobody_in()
    {
        var users = new MemoryUsers();
        var time = new FakeTimeProvider(DateTimeOffset.UtcNow);
        using var host = Host(users, time: time);
        var client = await SignedIn(host, "1");
        Assert.Equal(HttpStatusCode.OK, await Status(client));

        users.Down = true;

        await BecomesStatus(client, HttpStatusCode.Forbidden, time);
    }

    [Fact]
    public async Task A_caller_that_cancels_during_a_reload_locks_nobody_out()
    {
        var users = new MemoryUsers();
        using var host = Host(users);
        var client = await SignedIn(host, "1");
        using var aborted = new CancellationTokenSource();
        users.Reading = aborted.Cancel;

        await host.Services.GetRequiredService<UserAccess>().Reload(aborted.Token);

        Assert.Equal(HttpStatusCode.OK, await Status(client));
    }

    private static async Task BecomesStatus(HttpClient client, HttpStatusCode expected, FakeTimeProvider time)
    {
        var status = await Status(client);
        for (var i = 0; i < 500 && status != expected; i++)
        {
            time.Advance(UserAccessLoader.ReadEvery);
            await Task.Delay(10);
            status = await Status(client);
        }

        Assert.Equal(expected, status);
    }

    [Fact]
    public async Task A_reload_that_fails_lets_nobody_in()
    {
        var users = new MemoryUsers();
        using var host = Host(users);
        var client = await SignedIn(host, "1");
        users.Down = true;

        await Assert.ThrowsAsync<InvalidOperationException>(() => host.Services.GetRequiredService<UserAccess>().Reload(default));

        Assert.Equal(HttpStatusCode.Forbidden, await Status(client));
    }
}
