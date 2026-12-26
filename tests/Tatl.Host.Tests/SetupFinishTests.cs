using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Time.Testing;
using AspNet.Security.OAuth.GitHub;
using Tatl.Core;

namespace Tatl.Host.Tests;

public sealed class SetupTicketsTests
{
    private readonly FakeTimeProvider time = new(DateTimeOffset.UtcNow);

    [Fact]
    public void A_ticket_works_one_time()
    {
        var tickets = new SetupTickets(time);
        var ticket = tickets.Issue("1");

        Assert.True(tickets.Take(ticket, "1"));
        Assert.False(tickets.Take(ticket, "1"));
    }

    [Fact]
    public void A_ticket_that_is_too_old_of_an_older_epoch_or_changed_is_refused()
    {
        var tickets = new SetupTickets(time);
        var older = tickets.Issue("1");
        var changed = tickets.Issue("1");
        var old = tickets.Issue("1");

        Assert.False(tickets.Take(older, "2"));
        Assert.False(tickets.Take(changed[..^1] + (changed[^1] == '0' ? '1' : '0'), "1"));
        time.Advance(SetupTickets.Lifetime);
        Assert.False(tickets.Take(old, "1"));
    }

    [Fact]
    public void A_second_ticket_leaves_the_first_one_alive()
    {
        var tickets = new SetupTickets(time);
        var first = tickets.Issue("1");
        var second = tickets.Issue("1");

        Assert.True(tickets.Take(second, "1"));
        Assert.True(tickets.Take(first, "1"));
    }
}

[Trait("Backend", "Postgres")]
public sealed class SetupFinishTests(SetupPostgres postgres, Xunit.Abstractions.ITestOutputHelper output)
    : SetupHostTest(postgres, output), IClassFixture<SetupPostgres>
{
    private const string ClientId = "Iv1.abc123", Secret = "s3cr3t-value-0123456789";
    private const string Home = "http://" + Machine;

    private readonly FakeGitHub gitHub = new();

    private sealed record Setup(WebApplicationFactory<Program> Host, string Cookie);

    private WebApplicationFactory<Program> NewHost() => Host(services: s =>
    {
        // The request log has the address of each request, so that a test can search it for the ticket.
        s.AddLogging(l => l.AddFilter<CapturedLog>("Microsoft.AspNetCore", LogLevel.Trace));
        s.AddHttpClient<IGitHubAppCheck, GitHubAppCheck>().ConfigurePrimaryHttpMessageHandler(() => gitHub);
        s.PostConfigure<GitHubAuthenticationOptions>(TatlAuth.GitHubProvider, o => o.Backchannel = new HttpClient(gitHub, disposeHandler: false));
    });

    private async Task<(HttpStatusCode Status, JsonElement Body)> Call(Setup setup, HttpMethod method, string path, object? body = null)
    {
        var response = await Send(setup.Host, method, path, body: body, headers: ("Cookie", setup.Cookie));
        var text = await response.Content.ReadAsStringAsync();
        var shown = path == "/setup/ticket" ? Regex.Replace(text, "[0-9a-f]{64}", "<ticket>") : text;
        Output.WriteLine($"{method} {path}: {(int)response.StatusCode} {shown}".TrimEnd());
        return (response.StatusCode, text.StartsWith('{') ? JsonDocument.Parse(text).RootElement.Clone() : default);
    }

    private static string? Text(JsonElement body, string name) => body.GetProperty(name).GetString();

    /// <summary>Key, address, GitHub and probe in a first host.</summary>
    private async Task<Setup> BeforeRestart()
    {
        var key = await NewKey();
        var host = NewHost();
        var setup = new Setup(host, Cookie(await Unlock(host, key)));
        Assert.Equal(HttpStatusCode.OK, (await Call(setup, HttpMethod.Put, "/setup/address",
            new { publicAddress = "https://" + Name, proxyAddress = Proxy })).Status);
        Assert.Equal(HttpStatusCode.OK, (await Call(setup, HttpMethod.Put, "/setup/github", new { clientId = ClientId, clientSecret = Secret })).Status);
        var probe = (await Call(setup, HttpMethod.Post, "/setup/probe")).Body;
        var arrived = await Get(host, new Uri(Text(probe, "address")!).AbsolutePath, Proxy, Name, ("X-Forwarded-Proto", "https"));
        Assert.Equal(HttpStatusCode.NoContent, arrived.StatusCode);
        return setup;
    }

    private async Task<Setup> Restart(Setup setup)
    {
        var stopping = setup.Host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping;
        var (status, body) = await Call(setup, HttpMethod.Post, "/setup/finish");
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("manual", Text(body, "restart"));
        var stopped = new TaskCompletionSource();
        using var registration = stopping.Register(() => stopped.TrySetResult());
        await stopped.Task.WaitAsync(TimeSpan.FromSeconds(30));
        Output.WriteLine("the host stops, and starts again");
        return setup with { Host = NewHost() };
    }

    private async Task<Setup> AtTheSignIn() => await Restart(await BeforeRestart());

    private async Task<string> Ticket(Setup setup)
    {
        var (status, body) = await Call(setup, HttpMethod.Post, "/setup/ticket");
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal($"https://{Name}/setup/signin", Text(body, "address"));
        var ticket = Text(body, "ticket")!;
        Assert.Matches("^[0-9a-f]{64}$", ticket);
        return ticket;
    }

    private static FormUrlEncodedContent Form(string ticket) => new([new("ticket", ticket)]);

    /// <summary>The form that the setup page posts, as the proxy passes it on.</summary>
    private async Task<HttpResponseMessage> Post(Setup setup, string ticket, string? origin = Home, HttpContent? content = null, string peer = Proxy)
    {
        (string, string)[] headers = [("X-Forwarded-Proto", "https"), ("X-Forwarded-For", Public)];
        var response = await Send(setup.Host, HttpMethod.Post, "/setup/signin", peer, Name, content ?? Form(ticket),
            origin is null ? headers : [.. headers, ("Origin", origin)]);
        Output.WriteLine($"POST /setup/signin (Origin: {origin ?? "none"}): {(int)response.StatusCode} {response.Headers.Location?.GetLeftPart(UriPartial.Path)}".TrimEnd());
        return response;
    }

    private Task<HttpResponseMessage> Through(Setup setup, string path, params (string, string)[] headers) =>
        Get(setup.Host, path, Proxy, Name, [("X-Forwarded-Proto", "https"), ("X-Forwarded-For", Public), .. headers]);

    private sealed record Started(string State, string Cookies);

    private static Started Challenge(HttpResponseMessage response, HttpStatusCode status = HttpStatusCode.SeeOther)
    {
        Assert.Equal(status, response.StatusCode);
        var to = response.Headers.Location!;
        Assert.Equal("github.com", to.Host);
        var query = QueryHelpers.ParseQuery(to.Query);
        Assert.Equal($"https://{Name}/signin-github", query["redirect_uri"]);
        return new Started(query["state"]!, string.Join("; ", response.Headers.GetValues("Set-Cookie").Select(c => c.Split(';')[0])));
    }

    private async Task<HttpResponseMessage> Return(Setup setup, Started started, string answer = "code=abc")
    {
        var response = await Through(setup, $"/signin-github?{answer}&state={Uri.EscapeDataString(started.State)}", ("Cookie", started.Cookies));
        Output.WriteLine($"GET /signin-github: {(int)response.StatusCode} {response.Headers.Location}");
        return response;
    }

    private static string? Session(HttpResponseMessage response) =>
        response.Headers.TryGetValues("Set-Cookie", out var cookies)
            ? cookies.Select(c => c.Split(';')[0]).SingleOrDefault(c => c.StartsWith("__Host-tatl.auth=", StringComparison.Ordinal))
            : null;

    private async Task<HttpResponseMessage> SignIn(Setup setup, int id) =>
        await SignIn(setup, id, await Ticket(setup));

    private async Task<HttpResponseMessage> SignIn(Setup setup, int id, string ticket)
    {
        var started = Challenge(await Post(setup, ticket));
        gitHub.User = id;
        return await Return(setup, started);
    }

    private Task<List<string>> Admins() => Settings(async (_, db) =>
        (await db.Users.AsNoTracking().ToListAsync()).Where(u => u is { Role: UserRole.Admin, Status: UserStatus.Active })
            .Select(u => $"{u.Provider}:{u.UserId}").Order().ToList());

    private Task<bool> Done() => Settings(async (s, _) => (await s.Setup(default)).Done);

    private async Task AssertStillOpen(Setup setup, string reason)
    {
        Assert.Empty(await Admins());
        Assert.False(await Done());
        var state = (await Call(setup, HttpMethod.Get, "/setup/state")).Body;
        Assert.Equal("signin", Text(state, "next"));
        Assert.Contains(reason, Text(state, "signIn"));
    }

    private static void AssertBackAtThePage(HttpResponseMessage response)
    {
        Assert.Equal($"http://{Machine}/setup", response.Headers.Location!.ToString());
        Assert.Null(Session(response));
    }

    [Fact]
    public async Task The_whole_way_makes_the_first_person_who_signs_in_the_admin_and_closes_the_setup()
    {
        var setup = await AtTheSignIn();
        var state = (await Call(setup, HttpMethod.Get, "/setup/state")).Body;
        Assert.True(state.GetProperty("active").GetBoolean());
        var ticket = await Ticket(setup);
        var spare = await Ticket(setup);

        var posted = await Post(setup, ticket);
        var started = Challenge(posted);
        gitHub.User = 4711;
        var signedIn = await Return(setup, started);

        Assert.Equal("/settings.html#connections", signedIn.Headers.Location!.ToString());
        var session = Session(signedIn)!;
        var me = await Through(setup, "/api/me", ("Cookie", session));
        var body = await me.Content.ReadAsStringAsync();
        Output.WriteLine($"GET /api/me: {(int)me.StatusCode} {body}");
        Assert.Contains("\"userId\":\"4711\"", body);
        Assert.Contains("\"role\":\"Admin\"", body);
        Assert.Equal(["github:4711"], await Admins());
        Assert.True(await Done());

        Assert.Equal(HttpStatusCode.Forbidden, await Show("a direct visit of /setup", Page(setup.Host, "/setup")));
        Assert.Equal(HttpStatusCode.NotFound, await Show("/setup through the proxy", Through(setup, "/setup/state", ("Cookie", setup.Cookie))));
        Assert.Equal(HttpStatusCode.NotFound, (await Post(setup, spare)).StatusCode);
        await Settings(async (s, _) => Assert.Null((await s.Setup(default)).KeyExpiresAt));
        Assert.DoesNotContain(ticket, posted.Headers.Location!.ToString());
        Assert.DoesNotContain(ticket, signedIn.Headers.Location!.ToString());
        Assert.Contains(log.Lines, l => l.Contains("/setup/signin"));
        Assert.Contains(log.Lines, l => l.Contains("/signin-github"));
        Assert.DoesNotContain(log.Lines, l => l.Contains(ticket) || l.Contains(spare) || l.Contains(Secret));
    }

    [Fact]
    public async Task Two_people_with_two_tickets_give_one_admin_and_the_other_asks_for_access()
    {
        var setup = await AtTheSignIn();
        var first = Challenge(await Post(setup, await Ticket(setup)));
        var second = Challenge(await Post(setup, await Ticket(setup)));
        gitHub.UserOfCode = new() { ["one"] = 1, ["two"] = 2 };

        var both = await Task.WhenAll(Return(setup, first, "code=one"), Return(setup, second, "code=two"));

        var admin = Assert.Single(await Admins());
        var winner = admin == "github:1" ? 0 : 1;
        Assert.Equal("/settings.html#connections", both[winner].Headers.Location!.ToString());
        Assert.Equal("/", both[1 - winner].Headers.Location!.ToString());
        var other = await Through(setup, "/api/me", ("Cookie", Session(both[1 - winner])!));
        Assert.Equal(HttpStatusCode.Forbidden, other.StatusCode);
    }

    [Fact]
    public async Task A_sign_in_without_a_ticket_makes_nobody_anything()
    {
        await Complete(NewHost());
        await Save((ServerSettingNames.PublicHost, Name), (ServerSettingNames.KnownProxy, Proxy),
            (ServerSettingNames.GitHubClientId, ClientId), (ServerSettingNames.GitHubClientSecret, Secret));
        var setup = new Setup(NewHost(), "");
        var started = Challenge(await Through(setup, "/.auth/login/github"), HttpStatusCode.Found);
        await NewKey();
        setup.Host.Services.GetRequiredService<SetupMode>().Invalidate();
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Through(setup, "/.auth/login/github")).StatusCode);
        gitHub.User = 5;

        var signedIn = await Return(setup, started);

        Assert.Equal("/", signedIn.Headers.Location!.ToString());
        Assert.Empty(await Admins());
        Assert.False(await Done());
    }

    [Fact]
    public async Task A_ticket_that_was_used_is_too_old_of_an_older_epoch_or_changed_starts_no_sign_in()
    {
        var setup = await AtTheSignIn();
        var used = await Ticket(setup);
        Assert.True(setup.Host.Services.GetRequiredService<SetupTickets>().Take(used, "1"));
        await AssertDoesNotWork(await Post(setup, used));
        var changed = await Ticket(setup) + "0";
        var old = await Ticket(setup);
        time.Advance(SetupTickets.Lifetime);
        var older = await Ticket(setup);
        await NewKey();
        setup.Host.Services.GetRequiredService<SetupMode>().Invalidate();

        foreach (var ticket in new[] { changed, old, older, "" })
        {
            await AssertDoesNotWork(await Post(setup, ticket));
        }
    }

    [Theory]
    [InlineData("not a form")]
    [InlineData("a form without the field")]
    [InlineData("a form with a key that is too long")]
    [InlineData("a form that is cut off")]
    public async Task A_post_without_a_readable_ticket_starts_no_sign_in(string what)
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);
        HttpContent content = what switch
        {
            "not a form" => new StringContent($"{{\"ticket\":\"{ticket}\"}}", Encoding.UTF8, "application/json"),
            "a form without the field" => new FormUrlEncodedContent([new("other", ticket)]),
            "a form with a key that is too long" => new FormUrlEncodedContent([new("ticket", ticket), new(new string('k', 3000), "v")]),
            _ => new StringContent("--x\r\nContent-Disposition: form-data; name=\"ticket\"\r\n\r\n" + ticket,
                Encoding.UTF8, System.Net.Http.Headers.MediaTypeHeaderValue.Parse("multipart/form-data; boundary=x")),
        };

        await AssertDoesNotWork(await Post(setup, ticket, content: content));

        Challenge(await Post(setup, ticket));
    }

    [Fact]
    public async Task A_form_of_more_than_4096_bytes_starts_no_sign_in()
    {
        var host = (await AtTheSignIn()).Host;
        host.UseKestrel(0);
        host.StartServer();
        using var client = new HttpClient(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
        {
            BaseAddress = host.CreateClient().BaseAddress,
            Timeout = TimeSpan.FromSeconds(30),
        };
        var ticket = host.Services.GetRequiredService<SetupTickets>().Issue("1");

        async Task<HttpResponseMessage> PostPadded(int padding)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/setup/signin")
            {
                Content = new FormUrlEncodedContent([new("ticket", ticket), new("pad", new string('v', padding))]),
            };
            request.Headers.Host = Name;
            request.Headers.Add("X-Test-Remote", Proxy);
            request.Headers.Add("X-Forwarded-Proto", "https");
            request.Headers.Add("X-Forwarded-For", Public);
            request.Headers.Add("Origin", Home);
            var response = await client.SendAsync(request);
            Output.WriteLine($"POST /setup/signin with {padding} bytes of padding: {(int)response.StatusCode}");
            return response;
        }

        await AssertDoesNotWork(await PostPadded(4096));

        Challenge(await PostPadded(3000));
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("https://" + Name)]
    [InlineData("null")]
    [InlineData(null)]
    [InlineData("http://192.168.1.99:8080")]
    [InlineData("https://" + Machine)]
    [InlineData(Home + ".evil.example")]
    [InlineData(Home + "/setup")]
    public async Task A_post_that_is_not_from_the_setup_page_of_this_machine_is_forbidden_and_keeps_the_ticket(string? origin)
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);

        Assert.Equal(HttpStatusCode.Forbidden, (await Post(setup, ticket, origin)).StatusCode);

        Challenge(await Post(setup, ticket));
    }

    [Fact]
    public async Task The_home_address_gets_no_other_post_through_the_origin_check()
    {
        var setup = await AtTheSignIn();
        var other = await Send(setup.Host, HttpMethod.Post, "/setup/ticket", body: new { },
            headers: [("Cookie", setup.Cookie), ("Origin", "http://192.168.1.10:9999")]);
        Assert.Equal(HttpStatusCode.Forbidden, other.StatusCode);
    }

    [Fact]
    public async Task A_get_with_a_ticket_is_refused_and_leaves_the_ticket_unused()
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);

        Assert.Equal(HttpStatusCode.MethodNotAllowed, await Show("GET with a ticket", Through(setup, "/setup/signin?ticket=" + ticket)));

        Challenge(await Post(setup, ticket));
    }

    private static async Task AssertDoesNotWork(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains("does not work any more", await response.Content.ReadAsStringAsync());
    }

    [Theory]
    [InlineData("used twice")]
    [InlineData("too old")]
    public async Task A_ticket_that_ends_during_the_sign_in_leads_back_to_the_page(string how)
    {
        var setup = await AtTheSignIn();
        var started = Challenge(await Post(setup, await Ticket(setup)));
        gitHub.User = 4711;
        if (how == "too old")
        {
            time.Advance(SetupTickets.Lifetime);
        }
        else
        {
            var state = setup.Host.Services.GetRequiredService<Microsoft.Extensions.Options.IOptionsMonitor<GitHubAuthenticationOptions>>()
                .Get(TatlAuth.GitHubProvider).StateDataFormat.Unprotect(started.State)!;
            Assert.True(setup.Host.Services.GetRequiredService<SetupTickets>().Take(state.Items["tatl/setup-ticket"]!, "1"));
        }

        AssertBackAtThePage(await Return(setup, started));

        await AssertStillOpen(setup, "used before or is older");
    }

    [Fact]
    public async Task A_cancelled_sign_in_leads_back_with_a_reason_and_the_next_one_works()
    {
        var setup = await AtTheSignIn();
        var started = Challenge(await Post(setup, await Ticket(setup)));

        AssertBackAtThePage(await Return(setup, started, "error=access_denied"));

        await AssertStillOpen(setup, "was cancelled");
        await Ticket(setup);
        Assert.Equal(JsonValueKind.Null, (await Call(setup, HttpMethod.Get, "/setup/state")).Body.GetProperty("signIn").ValueKind);
        Assert.Equal("/settings.html#connections", (await SignIn(setup, 4711)).Headers.Location!.ToString());
    }

    [Theory]
    [InlineData("the code is refused")]
    [InlineData("the user cannot be read")]
    [InlineData("GitHub does not answer")]
    [InlineData("GitHub gives no user id")]
    [InlineData("the sign-in cookie is gone")]
    public async Task A_failed_sign_in_leads_back_with_a_reason(string failure)
    {
        var setup = await AtTheSignIn();
        var started = Challenge(await Post(setup, await Ticket(setup)));
        gitHub.Failure = failure;
        if (failure == "the sign-in cookie is gone")
        {
            started = started with { Cookies = "other=1" };
        }

        AssertBackAtThePage(await Return(setup, started));

        await AssertStillOpen(setup, "GitHub could not sign you in");
    }

    [Fact]
    public async Task A_database_that_fails_at_the_last_step_makes_no_admin_and_keeps_the_setup_open()
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);
        await Settings((_, db) => db.Database.ExecuteSqlRawAsync("ALTER TABLE users ADD CONSTRAINT broken CHECK (false) NOT VALID"));

        AssertBackAtThePage(await SignIn(setup, 4711, ticket));

        await AssertStillOpen(setup, "could not reach its database");
        await Settings((_, db) => db.Database.ExecuteSqlRawAsync("ALTER TABLE users DROP CONSTRAINT broken"));
        Assert.Equal("/settings.html#connections", (await SignIn(setup, 4711)).Headers.Location!.ToString());
    }

    [Fact]
    public async Task A_database_that_is_down_when_the_link_opens_gives_a_reason()
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);
        database.Down = true;

        var response = await Post(setup, ticket);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
        Assert.Contains("cannot reach its database", await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task A_cancel_after_somebody_else_finished_goes_to_the_start_page()
    {
        var setup = await AtTheSignIn();
        var other = Challenge(await Post(setup, await Ticket(setup)));
        await SignIn(setup, 1);

        var response = await Return(setup, other, "error=access_denied");

        Assert.Equal("/", response.Headers.Location!.ToString());
    }

    [Fact]
    public async Task Users_that_cannot_be_read_right_after_the_setup_do_not_undo_it()
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);
        await Settings((_, db) => db.Database.ExecuteSqlRawAsync(
            "CREATE FUNCTION spoil() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.created_at = 'infinity'; NEW.role = 'Nonsense'; RETURN NEW; END $$; "
            + "CREATE TRIGGER spoil BEFORE INSERT ON users FOR EACH ROW EXECUTE FUNCTION spoil()"));

        var signedIn = await SignIn(setup, 4711, ticket);

        Assert.Equal("/settings.html#connections", signedIn.Headers.Location!.ToString());
        Assert.True(await Done());
        Assert.Contains(log.Lines, l => l.Contains("the users cannot be read yet"));
    }

    [Fact]
    public async Task A_host_that_stops_before_the_sign_in_goes_on_at_the_right_step()
    {
        var before = await BeforeRestart();
        var state = (await Call(before, HttpMethod.Get, "/setup/state")).Body;
        Assert.False(state.GetProperty("active").GetBoolean());
        var early = await Call(before, HttpMethod.Post, "/setup/ticket");
        Assert.Equal(HttpStatusCode.Conflict, early.Status);
        Assert.Contains("start again", Text(early.Body, "title"));

        var after = before with { Host = NewHost() };
        var again = (await Call(after, HttpMethod.Get, "/setup/state")).Body;

        Assert.Equal("signin", Text(again, "next"));
        Assert.True(again.GetProperty("active").GetBoolean());
        await Ticket(after);
    }

    [Fact]
    public async Task Finish_and_ticket_need_the_cookie_and_the_steps_before_them()
    {
        var key = await NewKey();
        var host = NewHost();
        var setup = new Setup(host, Cookie(await Unlock(host, key)));

        foreach (var path in new[] { "/setup/finish", "/setup/ticket" })
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await Send(host, HttpMethod.Post, path)).StatusCode);
            var early = await Call(setup, HttpMethod.Post, path);
            Assert.Equal(HttpStatusCode.Conflict, early.Status);
            Assert.Contains("steps before this one", Text(early.Body, "title"));
        }

        Assert.False(host.Services.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping.IsCancellationRequested);
        database.Down = true;
        foreach (var path in new[] { "/setup/finish", "/setup/ticket" })
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Call(setup, HttpMethod.Post, path)).Status);
        }
    }

    [Fact]
    public async Task Only_the_proxy_reaches_the_sign_in_while_the_setup_is_open()
    {
        var setup = await AtTheSignIn();
        var ticket = await Ticket(setup);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Post(setup, ticket, peer: "10.0.0.99")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Get(setup.Host, "/signin-github", Public, Name)).StatusCode);
    }

    [Fact]
    public async Task A_reopened_setup_makes_the_person_who_signs_in_an_admin_and_leaves_the_others()
    {
        var setup = await AtTheSignIn();
        await SignIn(setup, 1);
        await Settings((_, db) => db.Database.ExecuteSqlRawAsync(
            "INSERT INTO users (provider, user_id, login, role, status, created_at) VALUES ('github', '2', 'two', 'User', 'Active', now()), ('github', '3', 'three', 'User', 'Blocked', now())"));
        var key = await NewKey();
        setup.Host.Services.GetRequiredService<SetupMode>().Invalidate();
        var reopened = setup with { Cookie = Cookie(await Unlock(setup.Host, key)) };

        var signedIn = await SignIn(reopened, 2);

        Assert.Equal("/settings.html#connections", signedIn.Headers.Location!.ToString());
        Assert.Equal(["github:1", "github:2"], await Admins());
        await Settings(async (_, db) => Assert.Equal(UserStatus.Blocked,
            (await db.Users.AsNoTracking().SingleAsync(u => u.UserId == "3")).Status));
    }

    private sealed class FakeGitHub : HttpMessageHandler
    {
        public int User { get; set; }
        public Dictionary<string, int> UserOfCode { get; set; } = [];
        public string? Failure { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            if (request.RequestUri!.Host == "github.com")
            {
                var sent = QueryHelpers.ParseQuery(await request.Content!.ReadAsStringAsync(cancellationToken));
                var code = sent["code"].ToString();
                return Failure switch
                {
                    "GitHub does not answer" => throw new TaskCanceledException("time-out"),
                    "the code is refused" => Json("{\"error\":\"bad_verification_code\"}"),
                    _ => Json(code == "tatl-setup-check" ? "{\"error\":\"bad_verification_code\"}"
                        : $"{{\"access_token\":\"t-{code}\",\"token_type\":\"bearer\"}}"),
                };
            }

            var id = UserOfCode.GetValueOrDefault(request.Headers.Authorization!.Parameter![2..], User);
            return Failure switch
            {
                "the user cannot be read" => new HttpResponseMessage(HttpStatusCode.InternalServerError),
                "GitHub gives no user id" => Json("{\"login\":\"nobody\"}"),
                _ => Json($"{{\"id\":{id},\"login\":\"user{id}\"}}"),
            };
        }

        private static HttpResponseMessage Json(string body) =>
            new(HttpStatusCode.OK) { Content = new StringContent(body, Encoding.UTF8, "application/json") };
    }
}
