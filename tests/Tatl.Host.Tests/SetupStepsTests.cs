using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Core;

namespace Tatl.Host.Tests;

public sealed class SetupAddressTests
{
    [Theory]
    [InlineData("https://tatl.example.com", "tatl.example.com")]
    [InlineData("  HTTPS://Tatl.Example.COM/  ", "tatl.example.com")]
    [InlineData("https://tatl.example.com:443", "tatl.example.com")]
    [InlineData("https://tatl.example.com.", "tatl.example.com")]
    [InlineData("https://m\u00fcller.example", "xn--mller-kva.example")]
    public void A_right_address_is_stored_as_a_plain_host_name(string typed, string stored)
    {
        Assert.True(SetupAddress.TryHost(typed, out var host, out _));
        Assert.Equal(stored, host);
    }

    [Theory]
    [InlineData(null, "https://")]
    [InlineData("tatl.example.com", "https://")]
    [InlineData("http://tatl.example.com", "https://")]
    [InlineData("https://tatl.example.com/tatl", "no path")]
    [InlineData("https://tatl.example.com?a=1", "no path")]
    [InlineData("https://me@tatl.example.com", "no user")]
    [InlineData("https://192.168.1.10", "not an IP address")]
    [InlineData("https://192.168.1", "not an IP address")]
    [InlineData("https://[fd00::1]", "not an IP address")]
    [InlineData("https://tatl example.com", "spaces")]
    [InlineData("https://tatl.example.com:8443", "port")]
    [InlineData("https://tatl", "full host name")]
    [InlineData("https://*.example.com", "full host name")]
    [InlineData("https://a.example.com;b.example.com", "full host name")]
    [InlineData("https://", "full host name")]
    public void A_wrong_address_is_refused_with_what_to_do(string? typed, string reason)
    {
        Assert.False(SetupAddress.TryHost(typed, out _, out var said));
        Assert.Contains(reason, said);
    }

    [Theory]
    [InlineData(" 10.0.0.206 ", "10.0.0.206")]
    [InlineData("::ffff:10.0.0.206", "10.0.0.206")]
    [InlineData("::ffff:192.168.1.5", "192.168.1.5")]
    [InlineData("192.168.1.5", "192.168.1.5")]
    [InlineData("172.16.0.1", "172.16.0.1")]
    [InlineData("172.31.255.254", "172.31.255.254")]
    [InlineData("127.0.0.1", "127.0.0.1")]
    public void A_right_proxy_address_is_stored_in_one_form(string typed, string stored)
    {
        Assert.True(SetupAddress.TryProxy(typed, IPAddress.Parse("192.168.1.20"), out var proxy, out _));
        Assert.Equal(stored, proxy);
    }

    [Theory]
    [InlineData(null, "IPv4 address of the proxy")]
    [InlineData("proxy.local", "IPv4 address of the proxy")]
    [InlineData("10", "IPv4 address of the proxy")]
    [InlineData("10.0.0.5:443", "IPv4 address of the proxy")]
    [InlineData("[fd00::5]:443", "IPv4 address of the proxy")]
    [InlineData("0.0.0.0", "cannot be a proxy")]
    [InlineData("224.0.0.1", "cannot be a proxy")]
    [InlineData("192.168.1.20", "lock you out")]
    [InlineData("::ffff:192.168.1.20", "lock you out")]
    [InlineData("fd00::5", "IPv4 only")]
    [InlineData("2001:db8::1", "IPv4 only")]
    [InlineData("fe80::1", "IPv4 only")]
    [InlineData("::1", "IPv4 only")]
    [InlineData("8.8.8.8", "home network")]
    [InlineData("::ffff:8.8.8.8", "home network")]
    [InlineData("100.64.0.5", "home network")]
    [InlineData("169.254.1.1", "home network")]
    [InlineData("172.15.0.1", "home network")]
    [InlineData("172.32.0.1", "home network")]
    [InlineData("192.169.0.1", "home network")]
    public void A_wrong_proxy_address_is_refused_with_what_to_do(string? typed, string reason)
    {
        Assert.False(SetupAddress.TryProxy(typed, IPAddress.Parse("::ffff:192.168.1.20"), out _, out var said));
        Assert.Contains(reason, said);
    }
}

[Trait("Backend", "Postgres")]
public sealed class SetupStepsTests(SetupPostgres postgres, Xunit.Abstractions.ITestOutputHelper output)
    : SetupHostTest(postgres, output), IClassFixture<SetupPostgres>
{
    private const string ClientId = "Iv1.abc123", Secret = "s3cr3t-value-0123456789";
    private static readonly object Address = new { publicAddress = "https://" + Name, proxyAddress = Proxy };
    private static readonly object App = new { clientId = ClientId, clientSecret = Secret };

    private readonly FakeGitHub gitHub = new();

    private async Task<(WebApplicationFactory<Program> Host, string Cookie)> Unlocked(Func<IServiceProvider, IServerSettings>? settings = null)
    {
        var key = await NewKey();
        var host = Host(settings: settings, services: s => s.AddHttpClient<IGitHubAppCheck, GitHubAppCheck>()
            .ConfigurePrimaryHttpMessageHandler(() => gitHub));
        return (host, settings is null ? Cookie(await Unlock(host, key)) : "");
    }

    private async Task<(HttpStatusCode Status, JsonElement Body)> Call((WebApplicationFactory<Program> Host, string Cookie) setup,
        HttpMethod method, string path, object? body = null)
    {
        (string, string)[] headers = setup.Cookie.Length > 0 ? [("Cookie", setup.Cookie)] : [];
        var response = await Send(setup.Host, method, path, body: body, headers: headers);
        var text = await response.Content.ReadAsStringAsync();
        Assert.DoesNotContain(Secret, text);
        Output.WriteLine(Regex.Replace($"{method} {path}: {(int)response.StatusCode} {text}", ",\"traceId\":\"[^\"]*\"", "").TrimEnd());
        return (response.StatusCode, text.Length > 0 ? JsonDocument.Parse(text).RootElement.Clone() : default);
    }

    private async Task<JsonElement> State((WebApplicationFactory<Program>, string) setup) => (await Call(setup, HttpMethod.Get, "/setup/state")).Body;

    private static string? Text(JsonElement body, string name) => body.GetProperty(name).GetString();

    private static string? Result(JsonElement state) =>
        state.GetProperty("probe") is { ValueKind: JsonValueKind.Object } probe ? Text(probe, "result") : null;

    private async Task<(WebApplicationFactory<Program> Host, string Cookie)> AtTheProbe()
    {
        var setup = await Unlocked();
        Assert.Equal(HttpStatusCode.OK, (await Call(setup, HttpMethod.Put, "/setup/address", Address)).Status);
        Assert.Equal(HttpStatusCode.OK, (await Call(setup, HttpMethod.Put, "/setup/github", App)).Status);
        return setup;
    }

    private async Task<string> NewProbe((WebApplicationFactory<Program>, string) setup)
    {
        var (status, body) = await Call(setup, HttpMethod.Post, "/setup/probe");
        Assert.Equal(HttpStatusCode.OK, status);
        var path = $"/setup/probe/{Text(body, "code")}";
        Assert.Equal($"https://{Name}{path}", Text(body, "address"));
        return path;
    }

    private static Task<HttpResponseMessage> Arrive(WebApplicationFactory<Program> host, string path, string peer = Proxy,
        string hostName = Name, string? proto = "https") =>
        proto is null ? Get(host, path, peer, hostName) : Get(host, path, peer, hostName, ("X-Forwarded-Proto", proto), ("X-Forwarded-For", Public));

    [Fact]
    public async Task The_steps_go_in_order_and_each_answer_says_what_is_next()
    {
        var setup = await Unlocked();
        Assert.Equal("address", Text(await State(setup), "next"));

        var early = await Call(setup, HttpMethod.Put, "/setup/github", App);
        Assert.Equal(HttpStatusCode.Conflict, early.Status);
        Assert.Contains("address first", Text(early.Body, "title"));
        Assert.Equal(HttpStatusCode.Conflict, (await Call(setup, HttpMethod.Post, "/setup/probe")).Status);
        Assert.Equal(0, gitHub.Calls);

        var wrong = await Call(setup, HttpMethod.Put, "/setup/address", new { publicAddress = "http://" + Name, proxyAddress = Proxy });
        Assert.Equal(HttpStatusCode.BadRequest, wrong.Status);
        var self = await Call(setup, HttpMethod.Put, "/setup/address", new { publicAddress = "https://" + Name, proxyAddress = Lan });
        Assert.Equal(HttpStatusCode.BadRequest, self.Status);
        Assert.Equal("address", Text(await State(setup), "next"));

        var saved = (await Call(setup, HttpMethod.Put, "/setup/address", Address)).Body;
        Assert.Equal("github", Text(saved, "next"));
        Assert.Equal($"https://{Name}/signin-github", Text(saved, "callbackAddress"));
        Assert.Equal(HttpStatusCode.Conflict, (await Call(setup, HttpMethod.Post, "/setup/probe")).Status);

        var app = (await Call(setup, HttpMethod.Put, "/setup/github", App)).Body;
        Assert.Equal("probe", Text(app, "next"));
        Assert.Equal($"https://{Name}/signin-github", Text(app, "callbackAddress"));
        Assert.Equal("set", Text(app, "clientSecret"));
        Assert.Equal(ClientId, Text(app, "clientId"));
        Assert.Null(app.GetProperty("warning").GetString());

        var probe = await NewProbe(setup);
        Assert.Equal("waiting", Result(await State(setup)));
        Assert.Equal(HttpStatusCode.NoContent, (await Arrive(setup.Host, probe)).StatusCode);

        var state = await State(setup);
        Assert.Equal("arrived", Result(state));
        Assert.Equal("signin", Text(state, "next"));
        Assert.DoesNotContain(log.Lines, l => l.Contains(Secret));
    }

    [Fact]
    public async Task A_changed_earlier_step_opens_the_later_ones_again_and_the_same_value_does_not()
    {
        var setup = await AtTheProbe();
        await Arrive(setup.Host, await NewProbe(setup));

        await Call(setup, HttpMethod.Put, "/setup/address", Address);
        await Call(setup, HttpMethod.Put, "/setup/github", App);
        Assert.Equal("signin", Text(await State(setup), "next"));

        var other = (await Call(setup, HttpMethod.Put, "/setup/github", new { clientId = "Iv1.other", clientSecret = Secret })).Body;
        Assert.Equal("probe", Text(other, "next"));
        Assert.Null(Result(other));

        await Arrive(setup.Host, await NewProbe(setup));
        var waiting = await NewProbe(setup);
        var moved = (await Call(setup, HttpMethod.Put, "/setup/address", new { publicAddress = "https://" + Name, proxyAddress = "10.0.0.207" })).Body;

        Assert.Equal("github", Text(moved, "next"));
        Assert.Null(Result(moved));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, waiting)).StatusCode);
        Assert.Equal("probe", Text((await Call(setup, HttpMethod.Put, "/setup/github", App)).Body, "next"));
    }

    [Theory]
    [InlineData(200, "{\"error\":\"incorrect_client_credentials\"}")]
    [InlineData(404, "{\"error\":\"Not Found\"}")]
    public async Task A_client_id_and_secret_that_GitHub_refuses_are_not_saved(int status, string answer)
    {
        gitHub.Answer(status, answer);
        var setup = await Unlocked();
        await Call(setup, HttpMethod.Put, "/setup/address", Address);

        var refused = await Call(setup, HttpMethod.Put, "/setup/github", App);

        Assert.Equal(HttpStatusCode.BadRequest, refused.Status);
        Assert.Contains("Copy both again", Text(refused.Body, "title"));
        var state = await State(setup);
        Assert.Equal("github", Text(state, "next"));
        Assert.Null(state.GetProperty("clientSecret").GetString());
        Assert.DoesNotContain(log.Lines, l => l.Contains(Secret));
        Assert.Contains($"client_secret={Secret}", gitHub.Sent);
        Assert.Contains("code=", gitHub.Sent);
    }

    [Theory]
    [InlineData(200, "{\"error\":\"incorrect_client_credentials\"}")]
    [InlineData(404, "{\"error\":\"Not Found\"}")]
    public async Task A_refusal_of_values_that_were_saved_unchecked_opens_the_GitHub_step_again(int status, string answer)
    {
        gitHub.Fail(new HttpRequestException("No route."));
        var setup = await AtTheProbe();
        var waiting = await NewProbe(setup);
        gitHub.Answer(status, answer);

        var other = await Call(setup, HttpMethod.Put, "/setup/github", new { clientId = "Iv1.other", clientSecret = Secret });
        Assert.Equal(HttpStatusCode.BadRequest, other.Status);
        Assert.Equal("probe", Text(await State(setup), "next"));

        Assert.Equal(HttpStatusCode.BadRequest, (await Call(setup, HttpMethod.Put, "/setup/github", App)).Status);

        var state = await State(setup);
        Assert.Equal("github", Text(state, "next"));
        Assert.Null(Result(state));
        Assert.Equal(HttpStatusCode.Conflict, (await Call(setup, HttpMethod.Post, "/setup/probe")).Status);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, waiting)).StatusCode);
    }

    [Fact]
    public async Task An_address_that_changes_during_the_check_at_GitHub_refuses_the_save()
    {
        var setup = await Unlocked();
        await Call(setup, HttpMethod.Put, "/setup/address", Address);
        gitHub.Before = () => Call(setup, HttpMethod.Put, "/setup/address",
            new { publicAddress = "https://other.example.com", proxyAddress = Proxy });

        var refused = await Call(setup, HttpMethod.Put, "/setup/github", App);

        Assert.Equal(HttpStatusCode.Conflict, refused.Status);
        Assert.Contains("address changed in the meantime", Text(refused.Body, "title"));
        var state = await State(setup);
        Assert.Equal("github", Text(state, "next"));
        Assert.Null(state.GetProperty("clientId").GetString());
        Assert.Null(state.GetProperty("clientSecret").GetString());
    }

    [Fact]
    public async Task An_answer_of_GitHub_in_an_unknown_charset_is_a_warning()
    {
        gitHub.Charset("nonsense");
        var setup = await Unlocked();
        await Call(setup, HttpMethod.Put, "/setup/address", Address);

        var saved = await Call(setup, HttpMethod.Put, "/setup/github", App);

        Assert.Equal(HttpStatusCode.OK, saved.Status);
        Assert.Contains("not checked", Text(saved.Body, "warning"));
    }

    [Theory]
    [InlineData("down")]
    [InlineData("slow")]
    [InlineData("html")]
    [InlineData("array")]
    [InlineData("other")]
    public async Task GitHub_out_of_reach_or_an_unknown_answer_is_a_warning(string how)
    {
        switch (how)
        {
            case "down": gitHub.Fail(new HttpRequestException("No route.")); break;
            case "slow": gitHub.Fail(new TaskCanceledException("Too slow.")); break;
            case "html": gitHub.Answer(502, "<html>Bad gateway</html>"); break;
            case "array": gitHub.Answer(200, "[]"); break;
            default: gitHub.Answer(429, "{\"error\":\"slow_down\"}"); break;
        }

        var setup = await Unlocked();
        await Call(setup, HttpMethod.Put, "/setup/address", Address);

        var saved = await Call(setup, HttpMethod.Put, "/setup/github", App);

        Assert.Equal(HttpStatusCode.OK, saved.Status);
        Assert.Contains("not checked", Text(saved.Body, "warning"));
        Assert.Equal("probe", Text(saved.Body, "next"));
        Assert.DoesNotContain(log.Lines, l => l.Contains(Secret));
    }

    [Theory]
    [InlineData("", Secret)]
    [InlineData(ClientId, null)]
    [InlineData("with space", Secret)]
    public async Task An_empty_or_broken_client_id_or_secret_is_refused_without_asking_GitHub(string? id, string? secret)
    {
        var setup = await Unlocked();
        await Call(setup, HttpMethod.Put, "/setup/address", Address);

        var refused = await Call(setup, HttpMethod.Put, "/setup/github", new { clientId = id, clientSecret = secret });

        Assert.Equal(HttpStatusCode.BadRequest, refused.Status);
        Assert.Contains("without spaces", Text(refused.Body, "title"));
        Assert.Equal(0, gitHub.Calls);
    }

    [Theory]
    [InlineData(Lan, Name, "https", "other-address", Lan)]
    [InlineData(Public, "wrong.example.com", null, "other-address", Public)]
    [InlineData(Proxy, Name, null, "no-https", "X-Forwarded-Proto")]
    [InlineData(Proxy, Name, "http", "no-https", "X-Forwarded-Proto")]
    [InlineData(Proxy, Name, "https, http", "no-https", "X-Forwarded-Proto")]
    [InlineData(Proxy, "10.0.0.50:8080", "https", "other-name", "10.0.0.50")]
    public async Task A_probe_that_comes_in_another_way_says_how(string peer, string hostName, string? proto, string result, string told)
    {
        var setup = await AtTheProbe();

        var arrival = await Arrive(setup.Host, await NewProbe(setup), peer, hostName, proto);

        Assert.Equal(HttpStatusCode.NoContent, arrival.StatusCode);
        var state = await State(setup);
        Assert.Equal("probe", Text(state, "next"));
        Assert.Equal(result, Result(state));
        Assert.Contains(told, Text(state.GetProperty("probe"), "reason"));
        if (result == "other-address")
        {
            Assert.Equal(peer, Text(state.GetProperty("probe"), "from"));
        }
    }

    [Fact]
    public async Task A_used_an_old_and_an_unknown_code_get_the_answer_of_any_visit_and_change_nothing()
    {
        var setup = await AtTheProbe();
        var used = await NewProbe(setup);
        await Arrive(setup.Host, used);

        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, used, Public)).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, "/setup/probe/nonsense")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, "/setup/probe")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Get(setup.Host, "/setup/probe/nonsense")).StatusCode);
        Assert.Equal("arrived", Result(await State(setup)));

        var replaced = await NewProbe(setup);
        var old = await NewProbe(setup);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, replaced)).StatusCode);
        time.Advance(SetupProgress.ProbeLifetime);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Arrive(setup.Host, old)).StatusCode);
        Assert.Equal("no-answer", Result(await State(setup)));
    }

    [Fact]
    public async Task A_probe_that_never_arrives_says_what_to_check()
    {
        var setup = await AtTheProbe();
        await NewProbe(setup);

        time.Advance(SetupProgress.ProbeLifetime);

        var state = await State(setup);
        Assert.Equal("no-answer", Result(state));
        Assert.Contains("name points to your proxy", Text(state.GetProperty("probe"), "reason"));
    }

    [Fact]
    public async Task A_new_probe_that_never_arrives_after_one_that_did_opens_the_step_again()
    {
        var setup = await AtTheProbe();
        await Arrive(setup.Host, await NewProbe(setup));

        await NewProbe(setup);
        time.Advance(SetupProgress.ProbeLifetime);

        var state = await State(setup);
        Assert.Equal("no-answer", Result(state));
        Assert.Equal("probe", Text(state, "next"));
    }

    [Fact]
    public async Task The_steps_need_the_cookie_and_are_gone_after_the_setup()
    {
        var setup = await AtTheProbe();
        var waiting = await NewProbe(setup);
        var without = (setup.Host, "");

        foreach (var (method, path) in Calls())
        {
            Assert.Equal(HttpStatusCode.Unauthorized, (await Call(without, method, path, method == HttpMethod.Put ? App : null)).Status);
            var proxied = await Send(setup.Host, method, path, Proxy, Name, headers: ("Cookie", setup.Cookie));
            Assert.Equal(HttpStatusCode.ServiceUnavailable, proxied.StatusCode);
        }

        await Complete(setup.Host);

        Assert.Equal(HttpStatusCode.NotFound, (await Arrive(setup.Host, waiting)).StatusCode);
        foreach (var (method, path) in Calls())
        {
            var closed = await Send(setup.Host, method, path, Proxy, Name, headers: ("Cookie", setup.Cookie));
            Assert.Equal(HttpStatusCode.NotFound, closed.StatusCode);
        }

        static (HttpMethod, string)[] Calls() =>
        [
            (HttpMethod.Get, "/setup/state"), (HttpMethod.Put, "/setup/address"),
            (HttpMethod.Put, "/setup/github"), (HttpMethod.Post, "/setup/probe"),
        ];
    }

    [Fact]
    public async Task A_database_that_fails_gives_a_reason_and_keeps_the_probe_waiting()
    {
        var setup = await AtTheProbe();
        var probe = await NewProbe(setup);

        database.Down = true;
        var failed = await Arrive(setup.Host, probe);
        var state = await Call(setup, HttpMethod.Get, "/setup/state");
        database.Down = false;

        Assert.Equal(HttpStatusCode.ServiceUnavailable, failed.StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, state.Status);
        Assert.Contains("cannot reach its database", Text(state.Body, "title"));
        Assert.Equal(HttpStatusCode.NoContent, (await Arrive(setup.Host, probe)).StatusCode);
    }

    [Fact]
    public async Task A_database_that_never_answers_a_step_ends_with_a_reason()
    {
        var key = await NewKey();
        var silent = false;
        var host = Host(settings: _ => new Scripted
        {
            OnLoad = () => silent
                ? new TaskCompletionSource<IReadOnlyDictionary<string, string>>().Task
                : Task.FromResult<IReadOnlyDictionary<string, string>>(new Dictionary<string, string>()),
        });
        var setup = (host, Cookie(await Unlock(host, key)));
        silent = true;

        var answer = await Call(setup, HttpMethod.Get, "/setup/state").WaitAsync(TimeSpan.FromSeconds(60));

        Assert.Equal(HttpStatusCode.ServiceUnavailable, answer.Status);
    }

    [Fact]
    public async Task A_failure_that_is_not_of_the_database_is_not_reported_as_one()
    {
        var key = await NewKey();
        var broken = false;
        var host = Host(settings: _ => new Scripted
        {
            OnLoad = () => broken
                ? throw new NotSupportedException("A programming error.")
                : Task.FromResult<IReadOnlyDictionary<string, string>>(new Dictionary<string, string>()),
        });
        var cookie = Cookie(await Unlock(host, key));
        broken = true;

        var thrown = await Record.ExceptionAsync(async () =>
        {
            var answer = await Send(host, HttpMethod.Get, "/setup/state", headers: ("Cookie", cookie));
            Assert.Equal(HttpStatusCode.InternalServerError, answer.StatusCode);
            Assert.DoesNotContain("cannot reach its database", await answer.Content.ReadAsStringAsync());
        });

        Assert.True(thrown is null or NotSupportedException, thrown?.ToString());
        Assert.DoesNotContain(log.Lines, l => l.Contains("cannot reach the database"));
    }

    private sealed class FakeGitHub : HttpMessageHandler
    {
        private Func<HttpResponseMessage> next = () => Json(200, "{\"error\":\"bad_verification_code\"}");

        public int Calls { get; private set; }
        public string Sent { get; private set; } = "";

        public void Answer(int status, string body) => next = () => Json(status, body);

        public void Fail(Exception e) => next = () => throw e;

        public Func<Task>? Before { get; set; }

        public void Charset(string charset) => next = () =>
        {
            var response = Json(200, "{}");
            response.Content.Headers.ContentType!.CharSet = charset;
            return response;
        };

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Calls++;
            Assert.Equal("https://github.com/login/oauth/access_token", request.RequestUri!.ToString());
            Sent = await request.Content!.ReadAsStringAsync(cancellationToken);
            if (Before is not null)
            {
                await Before();
            }

            return next();
        }

        private static HttpResponseMessage Json(int status, string body) =>
            new((HttpStatusCode)status) { Content = new StringContent(body, Encoding.UTF8, "application/json") };

        protected override void Dispose(bool disposing) { }
    }
}
