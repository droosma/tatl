using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Core;

namespace Tatl.Host.Tests;

/// <summary>While the data of a person is being cleared, no request gives that person access.</summary>
public sealed class ClearExclusionTests(Xunit.Abstractions.ITestOutputHelper output) : IDisposable
{
    private const string Data = "/api/users/github/42/data", Person = "/api/users/github/42";

    /// <summary>Holds the cleaner halfway: after the recordings, before the files and the user row.</summary>
    private sealed class HeldData : IUserDataStore
    {
        public readonly TaskCompletionSource Reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task DeleteRows(TenantId tenant, CancellationToken ct)
        {
            Reached.TrySetResult();
            await Release.Task;
        }
    }

    private sealed class GitHub : IGitHubUsers
    {
        public Task<GitHubUser?> Find(string login, CancellationToken ct) => Task.FromResult<GitHubUser?>(new("42", "Grace", null));
    }

    private readonly string root = Directory.CreateTempSubdirectory("tatl-exclude-").FullName;
    private readonly MemoryUsers users = new();
    private readonly HeldData data = new();
    private WebApplicationFactory<Program>? host;

    private static AppUser User(string id, UserRole role = UserRole.User, UserStatus status = UserStatus.Active) =>
        new("github", id, "login" + id, null, role, status, DateTimeOffset.UnixEpoch);

    public void Dispose()
    {
        data.Release.TrySetResult();
        host?.Dispose();
        Directory.Delete(root, recursive: true);
    }

    /// <summary>User 1 is the admin, user 42 is removed and user 7 is another removed person.</summary>
    private async Task<HttpClient> Admin()
    {
        users.Rows.AddRange([User("1", UserRole.Admin), User("42", status: UserStatus.Blocked), User("7", status: UserStatus.Blocked)]);
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(s =>
            {
                s.AddSingleton<IUserStore>(users);
                s.AddSingleton<IUserDataStore>(data);
                s.AddSingleton<IRecordingRepository>(new MemoryRecordings());
                s.AddSingleton<IGitHubUsers>(new GitHub());
            }));
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync("/.auth/login/github?userId=1");
        return client;
    }

    private async Task<(HttpStatusCode Status, string? Reason)> Send(HttpClient client, HttpMethod method, string path, object? body = null)
    {
        using var request = new HttpRequestMessage(method, path) { Content = body is null ? null : JsonContent.Create(body) };
        using var response = await client.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        output.WriteLine($"{method} {path} {(body is null ? "" : JsonSerializer.Serialize(body))} -> {(int)response.StatusCode} {text}");
        var reason = text.StartsWith('{') && JsonSerializer.Deserialize<JsonElement>(text).TryGetProperty("reason", out var r) ? r.GetString() : null;
        return (response.StatusCode, reason);
    }

    private static readonly (HttpStatusCode, string?) Clearing = (HttpStatusCode.Conflict, "clearing");

    private Task<(HttpStatusCode Status, string? Reason)> Clear(HttpClient admin) => Send(admin, HttpMethod.Delete, Data);

    private Task<(HttpStatusCode Status, string? Reason)> LetIn(HttpClient admin, string path = Person) => Send(admin, HttpMethod.Patch, path, new { status = "active" });

    [Fact]
    public async Task While_the_clear_runs_nothing_gives_the_person_access()
    {
        var admin = await Admin();
        var clear = Clear(admin);
        await data.Reached.Task.WaitAsync(TimeSpan.FromSeconds(30));
        var before = users.Rows.ToList();

        Assert.Equal(Clearing, await LetIn(admin));
        Assert.Equal(Clearing, await Send(admin, HttpMethod.Post, "/api/users", new { login = "grace" }));
        Assert.Equal(Clearing, await Clear(admin));
        Assert.Equal(Clearing, await Send(admin, HttpMethod.Post, "/api/access-requests/github/42", new { add = true }));
        Assert.Equal(before, users.Rows);
        Assert.Equal(HttpStatusCode.OK, (await LetIn(admin, "/api/users/github/7")).Status);

        data.Release.SetResult();
        Assert.Equal(HttpStatusCode.NoContent, (await clear).Status);
        Assert.DoesNotContain(users.Rows, u => u.UserId == "42");
        Assert.Equal(HttpStatusCode.Created, (await Send(admin, HttpMethod.Post, "/api/users", new { login = "grace" })).Status);
    }

    [Fact]
    public async Task While_another_request_gives_access_the_answer_is_busy()
    {
        var admin = await Admin();
        var actions = host!.Services.GetRequiredService<PersonActions>();
        using var other = actions.TryEnter("github", "42", PersonAction.GiveAccess, out _);
        var busy = (HttpStatusCode.Conflict, (string?)"busy");
        var before = users.Rows.ToList();

        Assert.Equal(busy, await LetIn(admin));
        Assert.Equal(busy, await Send(admin, HttpMethod.Post, "/api/users", new { login = "grace" }));
        Assert.Equal(busy, await Clear(admin));
        Assert.Equal(busy, await Send(admin, HttpMethod.Post, "/api/access-requests/github/42", new { add = true }));
        Assert.Equal(before, users.Rows);
    }

    [Fact]
    public async Task A_clear_that_fails_does_not_keep_the_person_locked()
    {
        var admin = await Admin();
        data.Release.SetException(new IOException("The database failed."));

        Assert.Equal(HttpStatusCode.InternalServerError, (await Clear(admin)).Status);

        Assert.Equal(HttpStatusCode.OK, (await LetIn(admin)).Status);
        Assert.Equal(UserStatus.Active, users.Rows.Single(u => u.UserId == "42").Status);
    }
}
