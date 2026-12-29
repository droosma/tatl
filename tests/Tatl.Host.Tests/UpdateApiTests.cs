using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using Tatl.Core;

namespace Tatl.Host.Tests;

public sealed class UpdateApiTests(Xunit.Abstractions.ITestOutputHelper output) : IDisposable
{
    private sealed class FakeGitHub : HttpMessageHandler
    {
        private int calls;
        public int Calls => calls;
        public HttpRequestMessage? Last { get; private set; }
        public Func<HttpResponseMessage> Answer = () => Tag("v0.6.0");
        public Task Held = Task.CompletedTask;

        public static HttpResponseMessage Tag(string tag) => new(HttpStatusCode.OK) { Content = JsonContent.Create(new { tag_name = tag }) };

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref calls);
            Last = request;
            await Held.WaitAsync(cancellationToken);
            return Answer();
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

    private const string Stopped = "The update stopped before its end.";
    private const string NotStarted = "The server did not start the update.";

    private readonly FakeGitHub gitHub = new();
    private readonly Logs logs = new();
    private readonly MemoryUsers users = new();
    private readonly FakeTimeProvider time = new(DateTimeOffset.UtcNow);
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("tatl-update-");

    private string Requests => Path.Combine(root.FullName, "requests");
    private string RequestFile => Path.Combine(Requests, "update");
    private string StateFile => Path.Combine(root.FullName, "update-state.json");
    private string Proc => Path.Combine(root.FullName, "proc");

    public void Dispose() => root.Delete(recursive: true);

    private WebApplicationFactory<Program> Host(string version = "0.5.0", bool folder = true)
    {
        if (folder) Directory.CreateDirectory(Requests);
        users.Rows.AddRange(new[] { ("1", UserRole.Admin), ("2", UserRole.User), ("3", UserRole.Admin), ("4", UserRole.Admin) }
            .Select(u => new AppUser("github", u.Item1, null, null, u.Item2, UserStatus.Active, DateTimeOffset.UnixEpoch)));
        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Update:RequestFolder", Requests)
            .UseSetting("Update:StateFile", StateFile)
            .UseSetting("Update:ProcFolder", Proc)
            .ConfigureLogging(l => l.AddProvider(logs))
            .ConfigureServices(s =>
            {
                s.AddSingleton<IUserStore>(users);
                s.AddSingleton<TimeProvider>(time);
                s.AddSingleton(new RunningRelease(version));
                s.AddHttpClient("TatlUpdate").ConfigurePrimaryHttpMessageHandler(() => gitHub);
            }));
    }

    private static HttpClient Client(WebApplicationFactory<Program> host) =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId = "1")
    {
        var client = Client(host);
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private async Task<(HttpStatusCode Status, JsonElement Body)> Send(HttpClient client, HttpMethod method, string path = "/api/update")
    {
        var response = await client.SendAsync(new HttpRequestMessage(method, path));
        var text = await response.Content.ReadAsStringAsync();
        output.WriteLine($"{method} {path} -> {(int)response.StatusCode} {text}");
        return (response.StatusCode, text.StartsWith('{') ? JsonSerializer.Deserialize<JsonElement>(text) : default);
    }

    private async Task<JsonElement> Get(HttpClient client)
    {
        var (status, body) = await Send(client, HttpMethod.Get);
        Assert.Equal(HttpStatusCode.OK, status);
        return body;
    }

    private Task<(HttpStatusCode Status, JsonElement Body)> Post(HttpClient client) => Send(client, HttpMethod.Post);

    private static string? Text(JsonElement body, string name) => body.GetProperty(name).GetString();

    private static (string?, string?, string?, string?, string?) Progress(JsonElement body) =>
        (Text(body, "state"), Text(body, "step"), Text(body, "from"), Text(body, "to"), Text(body, "message"));

    private void State(string state, string? step = null, string? from = "0.4.0", string? to = "0.5.0", string? message = null, int pid = 1234, long start = 567890) =>
        File.WriteAllText(StateFile, JsonSerializer.Serialize(new { state, step, from, to, message, at = "2026-12-29T10:00:00Z", pid, start }));

    private void Process(int pid, long start, string name = "update")
    {
        var folder = Directory.CreateDirectory(Path.Combine(Proc, $"{pid}"));
        var before = string.Join(' ', Enumerable.Range(4, 18));
        File.WriteAllText(Path.Combine(folder.FullName, "stat"), $"{pid} ({name}) S {before} {start} 0 0\n");
    }

    private void OldRequest(TimeSpan age)
    {
        File.WriteAllText(RequestFile, "");
        File.SetLastWriteTimeUtc(RequestFile, (time.GetUtcNow() - age).UtcDateTime);
    }

    [Fact]
    public async Task Only_an_admin_reaches_the_update_routes()
    {
        using var host = Host();
        var anonymous = Client(host);
        var user = await SignedIn(host, "2");
        var former = await SignedIn(host, "3");
        var change = await (await SignedIn(host)).PatchAsJsonAsync("/api/users/github/3", new { role = "user" });
        Assert.Equal(HttpStatusCode.OK, change.StatusCode);
        var blocked = await SignedIn(host, "4");
        var block = await (await SignedIn(host)).PatchAsJsonAsync("/api/users/github/4", new { status = "blocked" });
        Assert.Equal(HttpStatusCode.OK, block.StatusCode);

        foreach (var (client, expected) in new[] { (anonymous, HttpStatusCode.Unauthorized), (user, HttpStatusCode.Forbidden), (former, HttpStatusCode.Forbidden), (blocked, HttpStatusCode.Forbidden) })
        {
            foreach (var method in new[] { HttpMethod.Get, HttpMethod.Post })
            {
                var response = await client.SendAsync(new HttpRequestMessage(method, "/api/update"));
                output.WriteLine($"{method} /api/update -> {(int)response.StatusCode}");
                Assert.Equal(expected, response.StatusCode);
                Assert.Empty(await response.Content.ReadAsByteArrayAsync());
            }
        }

        Assert.False(File.Exists(RequestFile));
        Assert.Equal(0, gitHub.Calls);
    }

    [Fact]
    public async Task A_start_from_another_site_is_refused()
    {
        using var host = Host();
        var admin = await SignedIn(host);
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/update");
        request.Headers.Add("Origin", "https://evil.example");

        var response = await admin.SendAsync(request);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.False(File.Exists(RequestFile));
        Assert.Equal(0, gitHub.Calls);
    }

    [Fact]
    public async Task Another_site_cannot_read_the_state()
    {
        using var host = Host();
        var admin = Client(host);
        var login = await admin.GetAsync("/.auth/login/github?userId=1");
        var request = new HttpRequestMessage(HttpMethod.Get, "/api/update");
        request.Headers.Add("Origin", "https://evil.example");

        var response = await admin.SendAsync(request);

        Assert.Contains("samesite=lax", Assert.Single(login.Headers.GetValues("Set-Cookie")), StringComparison.OrdinalIgnoreCase);
        Assert.False(response.Headers.Contains("Access-Control-Allow-Origin"));
    }

    [Fact]
    public async Task An_admin_sees_the_release_and_the_newer_one_without_a_cache()
    {
        using var host = Host();
        var admin = await SignedIn(host);
        Assert.Equal(0, gitHub.Calls);

        var response = await admin.GetAsync("/api/update");
        var text = await response.Content.ReadAsStringAsync();
        output.WriteLine(text);

        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Equal("""{"current":"0.5.0","latest":"0.6.0","available":true,"notesUrl":"https://github.com/droosma/tatl/releases/tag/v0.6.0","supported":true,"state":"idle","step":null,"from":null,"to":null,"message":null}""", text);
        Assert.Equal("https://api.github.com/repos/droosma/tatl/releases/latest", gitHub.Last!.RequestUri!.AbsoluteUri);
        Assert.Equal("Tatl", gitHub.Last.Headers.UserAgent.ToString());
        Assert.Equal("application/vnd.github+json", gitHub.Last.Headers.Accept.ToString());
        Assert.Null(gitHub.Last.Headers.Authorization);
        Assert.Equal(GitHubUsers.Timeout, host.Services.GetRequiredService<IHttpClientFactory>().CreateClient("TatlUpdate").Timeout);
    }

    [Theory]
    [InlineData("0.5.0", "v0.4.9", "0.4.9", false)]
    [InlineData("0.5.0", "v0.5.0", "0.5.0", false)]
    [InlineData("0.5.0", "v0.5.1", "0.5.1", true)]
    [InlineData("0.9.0", "v0.10.0", "0.10.0", true)]
    [InlineData("0.5.0", "nightly", null, false)]
    [InlineData("0.5.0", "0.6.0", null, false)]
    [InlineData("0.5.0", "v0.6", null, false)]
    [InlineData("0.5.0", "v0.6.0-rc1", null, false)]
    public async Task Only_a_higher_release_is_available(string current, string tag, string? latest, bool available)
    {
        gitHub.Answer = () => FakeGitHub.Tag(tag);
        using var host = Host(current);

        var body = await Get(await SignedIn(host));

        Assert.Equal(latest, Text(body, "latest"));
        Assert.Equal(available, body.GetProperty("available").GetBoolean());
        Assert.Equal(latest is null, Text(body, "notesUrl") is null);
    }

    [Theory]
    [InlineData("dev", true, null)]
    [InlineData("0.5.0-rc1", true, "0.5.0-rc1")]
    [InlineData("0.5.0", false, "0.5.0")]
    public async Task A_server_that_cannot_update_itself_asks_nothing_and_refuses_a_start(string version, bool folder, string? current)
    {
        using var host = Host(version, folder);
        var admin = await SignedIn(host);

        var body = await Get(admin);
        var (status, refusal) = await Post(admin);

        Assert.Equal((current, null, false), (Text(body, "current"), Text(body, "latest"), body.GetProperty("supported").GetBoolean()));
        Assert.Equal((HttpStatusCode.ServiceUnavailable, "not-supported"), (status, Text(refusal, "reason")));
        Assert.False(File.Exists(RequestFile));
        Assert.Equal(0, gitHub.Calls);
    }

    [Theory]
    [InlineData("server-error")]
    [InlineData("limit")]
    [InlineData("redirect")]
    [InlineData("no-connection")]
    [InlineData("timeout")]
    [InlineData("not-json")]
    [InlineData("null")]
    [InlineData("no-tag")]
    [InlineData("bad-charset")]
    public async Task GitHub_without_an_answer_gives_no_latest_and_is_asked_again_after_an_hour(string fault)
    {
        static HttpResponseMessage Json(string text) => new(HttpStatusCode.OK) { Content = new StringContent(text, Encoding.UTF8, "application/json") };
        gitHub.Answer = () => fault switch
        {
            "server-error" => new(HttpStatusCode.InternalServerError),
            "limit" => new(HttpStatusCode.Forbidden),
            "redirect" => new(HttpStatusCode.MovedPermanently),
            "no-connection" => throw new HttpRequestException("no route"),
            "timeout" => throw new TaskCanceledException("timeout"),
            "not-json" => Json("<html>"),
            "null" => Json("null"),
            "no-tag" => Json("{}"),
            _ => BadCharset(),
        };
        using var host = Host();
        var admin = await SignedIn(host);

        var body = await Get(admin);

        Assert.Equal((null, false), (Text(body, "latest"), body.GetProperty("available").GetBoolean()));
        gitHub.Answer = () => FakeGitHub.Tag("v0.6.0");
        time.Advance(TimeSpan.FromMinutes(59));
        Assert.Null(Text(await Get(admin), "latest"));
        Assert.Equal(1, gitHub.Calls);
        time.Advance(TimeSpan.FromMinutes(1));
        Assert.Equal("0.6.0", Text(await Get(admin), "latest"));
        Assert.Equal(2, gitHub.Calls);

        static HttpResponseMessage BadCharset()
        {
            var response = Json("{}");
            response.Content.Headers.ContentType!.CharSet = "nothing";
            return response;
        }
    }

    [Fact]
    public async Task Calls_at_the_same_time_ask_GitHub_once_also_when_the_first_caller_goes_away()
    {
        var answer = new TaskCompletionSource();
        gitHub.Held = answer.Task;
        using var host = Host();
        var admin = await SignedIn(host);
        using var gone = new CancellationTokenSource();

        var first = admin.GetAsync("/api/update", gone.Token);
        while (gitHub.Calls == 0) await Task.Delay(10);
        var others = new[] { Get(admin), Get(admin) };
        await gone.CancelAsync();
        answer.SetResult();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);

        Assert.All(await Task.WhenAll(others), body => Assert.Equal("0.6.0", Text(body, "latest")));
        Assert.Equal(1, gitHub.Calls);
    }

    [Theory]
    [InlineData("checking")]
    [InlineData("waiting")]
    [InlineData("saving")]
    [InlineData("installing")]
    public async Task A_running_update_shows_its_step(string step)
    {
        using var host = Host();
        State("running", step, "0.5.0", "0.6.0");
        Process(1234, 567890, "a ) name (with) spaces");

        Assert.Equal(("running", step, "0.5.0", "0.6.0", null), Progress(await Get(await SignedIn(host))));
    }

    [Theory]
    [InlineData("done", "0.5.0", null, "done", "0.5.0", null)]
    [InlineData("done", "0.6.0", null, "idle", null, null)]
    [InlineData("done", null, null, "idle", null, null)]
    [InlineData("failed", "0.6.0", "Tatl is not quiet.", "failed", "0.6.0", "Tatl is not quiet.")]
    [InlineData("paused", "0.6.0", null, "idle", null, null)]
    public async Task The_end_of_an_update_comes_from_the_state_file(string state, string? to, string? message, string expected, string? expectedTo, string? expectedMessage)
    {
        using var host = Host();
        State(state, null, "0.4.0", to, message);

        Assert.Equal((expected, null, expected == "idle" ? null : "0.4.0", expectedTo, expectedMessage), Progress(await Get(await SignedIn(host))));
    }

    [Theory]
    [InlineData("failed", "0.4.0", "0.5.0", "done", null)]
    [InlineData("running", "0.4.0", "0.5.0", "done", null)]
    [InlineData("failed", "0.4.0", "0.6.0", "failed", "Tatl is not quiet.")]
    [InlineData("running", "0.4.0", "0.6.0", "failed", Stopped)]
    [InlineData("failed", "0.5.0", "0.5.0", "failed", "Tatl is not quiet.")]
    [InlineData("running", "0.5.0", "0.5.0", "failed", Stopped)]
    public async Task An_update_to_the_running_release_has_not_failed(string state, string from, string to, string expected, string? message)
    {
        using var host = Host();
        State(state, null, from, to, state == "failed" ? "Tatl is not quiet." : null);

        Assert.Equal((expected, null, from, to, message), Progress(await Get(await SignedIn(host))));
    }

    [Theory]
    [InlineData("missing")]
    [InlineData("empty")]
    [InlineData("half")]
    [InlineData("null")]
    [InlineData("list")]
    [InlineData("wrong-type")]
    [InlineData("folder")]
    [InlineData("no-pid")]
    public async Task A_state_file_that_cannot_be_read_is_idle(string damage)
    {
        using var host = Host();
        if (damage == "folder") Directory.CreateDirectory(StateFile);
        else if (damage != "missing")
            File.WriteAllText(StateFile, damage switch
            {
                "empty" => "",
                "half" => """{"state":"runn""",
                "null" => "null",
                "list" => "[]",
                "wrong-type" => """{"state":"running","pid":"x","start":1}""",
                _ => """{"state":"running","step":"saving"}""",
            });

        Assert.Equal(("idle", null, null, null, null), Progress(await Get(await SignedIn(host))));
    }

    [Theory]
    [InlineData("gone")]
    [InlineData("pid-used-again")]
    [InlineData("damaged-stat")]
    public async Task A_running_update_whose_process_is_gone_has_failed_and_does_not_block_a_start(string process)
    {
        using var host = Host();
        State("running", "saving", "0.5.0", "0.6.0");
        if (process == "pid-used-again") Process(1234, 999);
        if (process == "damaged-stat")
        {
            Directory.CreateDirectory(Path.Combine(Proc, "1234"));
            File.WriteAllText(Path.Combine(Proc, "1234", "stat"), "1234 (sh) S");
        }
        var admin = await SignedIn(host);

        Assert.Equal(("failed", null, "0.5.0", "0.6.0", Stopped), Progress(await Get(admin)));
        Assert.Equal(HttpStatusCode.Accepted, (await Post(admin)).Status);
    }

    [Fact]
    public async Task A_request_is_running_until_it_is_older_than_two_minutes()
    {
        using var host = Host();
        var admin = await SignedIn(host);
        State("failed", message: "earlier");

        OldRequest(TimeSpan.FromMinutes(2));
        Assert.Equal(("running", null, null, null, null), Progress(await Get(admin)));

        time.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(("failed", null, null, null, NotStarted), Progress(await Get(admin)));

        Assert.Equal(HttpStatusCode.Accepted, (await Post(admin)).Status);
        Assert.Equal("running", Text(await Get(admin), "state"));
    }

    [Fact]
    public async Task An_old_request_does_not_hide_an_update_that_runs()
    {
        using var host = Host();
        var admin = await SignedIn(host);
        OldRequest(TimeSpan.FromHours(1));
        State("running", "waiting", "0.5.0", "0.6.0");
        Process(1234, 567890);

        Assert.Equal("running", Text(await Get(admin), "state"));
        Assert.Equal("update-running", Text((await Post(admin)).Body, "reason"));
    }

    [Fact]
    public async Task A_start_makes_one_empty_file_takes_no_input_and_is_logged()
    {
        using var host = Host();
        var admin = await SignedIn(host);

        var response = await admin.PostAsJsonAsync("/api/update?version=9.9.9&file=other", new { version = "9.9.9", file = "../other" });
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        Assert.Equal(("running", null, null, null, null), Progress(body));
        Assert.Equal(("0.5.0", "0.6.0"), (Text(body, "current"), Text(body, "latest")));
        Assert.Equal(RequestFile, Assert.Single(Directory.EnumerateFileSystemEntries(Requests)));
        Assert.Equal(0, new FileInfo(RequestFile).Length);
        lock (logs.Lines) Assert.Contains("User github:1 started an update from 0.5.0 to 0.6.0.", logs.Lines);
    }

    [Fact]
    public async Task A_start_without_a_known_latest_release_leaves_the_check_to_the_server()
    {
        gitHub.Answer = () => new(HttpStatusCode.InternalServerError);
        using var host = Host();

        var (status, body) = await Post(await SignedIn(host));

        Assert.Equal((HttpStatusCode.Accepted, "running", null), (status, Text(body, "state"), Text(body, "latest")));
        Assert.True(File.Exists(RequestFile));
        lock (logs.Lines) Assert.Contains("User github:1 started an update from 0.5.0 to the newest release.", logs.Lines);
    }

    [Fact]
    public async Task A_running_update_refuses_a_start_before_the_release_is_compared()
    {
        gitHub.Answer = () => FakeGitHub.Tag("v0.5.0");
        using var host = Host();
        State("running", "checking", "0.5.0", null);
        Process(1234, 567890);

        var (status, body) = await Post(await SignedIn(host));

        Assert.Equal((HttpStatusCode.Conflict, "update-running"), (status, Text(body, "reason")));
        Assert.False(File.Exists(RequestFile));
    }

    [Theory]
    [InlineData("v0.5.0")]
    [InlineData("v0.4.0")]
    public async Task The_newest_release_refuses_a_start(string tag)
    {
        gitHub.Answer = () => FakeGitHub.Tag(tag);
        using var host = Host();

        var (status, body) = await Post(await SignedIn(host));

        Assert.Equal((HttpStatusCode.Conflict, "already-current"), (status, Text(body, "reason")));
        Assert.False(File.Exists(RequestFile));
    }

    [Fact]
    public async Task Two_starts_at_the_same_time_make_one_request()
    {
        var answer = new TaskCompletionSource();
        gitHub.Held = answer.Task;
        using var host = Host();
        var admin = await SignedIn(host);

        var both = new[] { Post(admin), Post(admin) };
        while (gitHub.Calls == 0) await Task.Delay(10);
        answer.SetResult();
        var results = await Task.WhenAll(both);

        Assert.Equal([HttpStatusCode.Accepted, HttpStatusCode.Conflict], results.Select(r => r.Status).Order());
        Assert.Equal("update-running", Text(results.Single(r => r.Status == HttpStatusCode.Conflict).Body, "reason"));
        Assert.Equal(1, gitHub.Calls);
    }

    [Fact]
    public async Task A_folder_that_cannot_be_written_gives_not_started()
    {
        if (OperatingSystem.IsWindows() || Environment.UserName == "root") return;
        using var host = Host();
        var admin = await SignedIn(host);
        File.SetUnixFileMode(Requests, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            var (status, body) = await Post(admin);

            Assert.Equal((HttpStatusCode.ServiceUnavailable, "not-started"), (status, Text(body, "reason")));
            Assert.False(File.Exists(RequestFile));
            lock (logs.Lines) Assert.Contains("User github:1 could not start an update: the request file cannot be made.", logs.Lines);
        }
        finally
        {
            File.SetUnixFileMode(Requests, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }
}
