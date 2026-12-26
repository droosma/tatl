using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Time.Testing;
using Npgsql;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Testcontainers.PostgreSql;

namespace Tatl.Host.Tests;

public sealed class SetupDirectTests
{
    private static readonly IPAddress Own = IPAddress.Parse("192.168.1.10");
    private static readonly IPAddress Proxy = IPAddress.Parse("10.0.0.206");

    private static bool IsDirect(string? peer, string host = "192.168.1.10:8080", string? header = null)
    {
        var context = new DefaultHttpContext();
        context.Request.Host = new HostString(host);
        if (header is not null)
        {
            context.Request.Headers[header] = "203.0.113.5";
        }

        return SetupGate.IsDirect(context.Request, peer is null ? null : IPAddress.Parse(peer), [Own, IPAddress.Parse("fd00::10")], [Proxy]);
    }

    [Theory]
    [InlineData("192.168.1.20", true)]
    [InlineData("10.1.2.3", true)]
    [InlineData("172.16.0.1", true)]
    [InlineData("172.31.255.1", true)]
    [InlineData("169.254.1.1", true)]
    [InlineData("127.0.0.1", true)]
    [InlineData("::1", true)]
    [InlineData("fe80::1%3", true)]
    [InlineData("fd12::1", true)]
    [InlineData("::ffff:192.168.1.20", true)]
    [InlineData("203.0.113.5", false)]
    [InlineData("172.32.0.1", false)]
    [InlineData("2001:db8::1", false)]
    [InlineData("::ffff:203.0.113.5", false)]
    [InlineData("10.0.0.206", false)] // the proxy
    [InlineData("::ffff:10.0.0.206", false)] // the proxy, as an IPv4 address in IPv6 form
    [InlineData(null, false)]
    public void Only_a_local_peer_that_is_not_the_proxy_is_direct(string? peer, bool direct) => Assert.Equal(direct, IsDirect(peer));

    [Theory]
    [InlineData("Forwarded")]
    [InlineData("X-Forwarded-For")]
    [InlineData("X-Forwarded-Host")]
    [InlineData("X-Forwarded-Proto")]
    [InlineData("X-Forwarded-Port")]
    [InlineData("X-Real-IP")]
    [InlineData("X-Original-For")]
    [InlineData("X-Original-Host")]
    [InlineData("x-original-proto")]
    public void Each_forwarded_header_makes_a_visit_not_direct(string header) => Assert.False(IsDirect("192.168.1.20", header: header));

    [Theory]
    [InlineData("192.168.1.10", true)]
    [InlineData("LOCALHOST:8080", true)]
    [InlineData("127.0.0.1", true)]
    [InlineData("[::1]:8080", true)]
    [InlineData("[fd00::10]:8080", true)]
    [InlineData("[::ffff:192.168.1.10]", true)]
    [InlineData("192.168.1.11", false)]
    [InlineData("tatl.example.com", false)]
    [InlineData("", false)]
    public void Only_a_host_that_is_an_address_of_this_machine_is_direct(string host, bool direct) => Assert.Equal(direct, IsDirect("192.168.1.20", host));

    [Theory]
    [InlineData("http://192.168.1.10:8080", true)]
    [InlineData("http://[fd00::10]:8080", true)]
    [InlineData("http://localhost:8080", true)]
    [InlineData("http://192.168.1.11:8080", false)]
    [InlineData("https://192.168.1.10:8080", false)]
    [InlineData("http://192.168.1.10:8080/", false)]
    [InlineData("http://user@192.168.1.10:8080", false)]
    [InlineData("null", false)]
    [InlineData("", false)]
    public void Only_an_origin_at_an_address_of_this_machine_is_the_setup_page(string origin, bool home) =>
        Assert.Equal(home, SetupGate.IsHomeOrigin(origin, [IPAddress.Parse("192.168.1.10"), IPAddress.Parse("fd00::10")]));
}

[Trait("Backend", "Postgres")]
public sealed class SetupGateTests(SetupPostgres postgres, Xunit.Abstractions.ITestOutputHelper output) : SetupHostTest(postgres, output), IClassFixture<SetupPostgres>
{
    [Fact]
    public async Task While_it_is_open_a_direct_visit_to_a_page_goes_to_the_setup()
    {
        var host = Host();

        foreach (var path in new[] { "/", "/settings.html", "/.auth/login/github", "/setup.html" })
        {
            var page = await Page(host, path);
            Assert.Equal(HttpStatusCode.Redirect, page.StatusCode);
            Assert.Equal("/setup", page.Headers.Location!.OriginalString);
        }

        var setup = await Page(host, "/setup");
        Assert.Equal("setup.html", await setup.Content.ReadAsStringAsync());
        Assert.Equal("default-src 'self'; connect-src 'self' https:; form-action 'none'; frame-ancestors 'none'",
            Assert.Single(setup.Headers.GetValues("Content-Security-Policy")));
        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/setup.css")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/lib/setup-page.js")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Get(host, "/sw.js")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Get(host, "/lib/missing.js")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, await Show("open, direct GET /api/me", Get(host, "/api/me")));
        Assert.Contains("setup not finished", await (await Get(host, "/api/me")).Content.ReadAsStringAsync());
        Assert.NotEqual(HttpStatusCode.Forbidden, (await Get(host, "/health")).StatusCode);
        Assert.Contains("\"status\"", await (await Get(host, "/health")).Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task The_setup_page_may_send_a_form_to_the_saved_public_address_and_on_to_GitHub_only()
    {
        await Save((ServerSettingNames.PublicHost, Name));

        var page = await Page(Host(), "/setup");

        Assert.Equal($"default-src 'self'; connect-src 'self' https:; form-action https://{Name} https://github.com; frame-ancestors 'none'",
            Assert.Single(page.Headers.GetValues("Content-Security-Policy")));
        Assert.Equal("strict-origin-when-cross-origin", Assert.Single(page.Headers.GetValues("Referrer-Policy")));
    }

    [Fact]
    public async Task A_setup_page_whose_public_address_cannot_be_read_may_send_no_form()
    {
        await Save((ServerSettingNames.PublicHost, Name));
        var host = Host();
        Assert.Equal(HttpStatusCode.OK, (await Page(host, "/setup")).StatusCode);
        database.Down = true;

        var page = await Page(host, "/setup");

        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Contains("form-action 'none';", Assert.Single(page.Headers.GetValues("Content-Security-Policy")));
        Assert.Contains(log.Lines, l => l.Contains("The public address for the setup page cannot be read."));
    }

    [Theory]
    [InlineData(Public, Machine, null)]
    [InlineData(Proxy, Name, "X-Forwarded-For")]
    [InlineData(Proxy, Machine, null)]
    [InlineData(Lan, Name, null)]
    [InlineData(Lan, Machine, "X-Real-IP")]
    public async Task A_visit_that_is_not_direct_learns_nothing_about_the_setup(string peer, string hostName, string? header)
    {
        await Save((ServerSettingNames.KnownProxy, Proxy));
        var host = Host();
        (string, string)[] headers = header is null ? [("Accept", "text/html")] : [("Accept", "text/html"), (header, Public)];
        var bodies = new HashSet<string>();

        foreach (var path in new[] { "/", "/setup", "/setup.css", "/api/me", "/setup/unlock", "/no-such-page" })
        {
            var response = await Get(host, path, peer, hostName, headers);
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            Assert.Null(response.Headers.Location);
            bodies.Add(System.Text.RegularExpressions.Regex.Replace(await response.Content.ReadAsStringAsync(), "\"traceId\":\"[^\"]*\"", ""));
        }

        Assert.DoesNotContain("/setup", Assert.Single(bodies));
        var unlock = await Send(host, HttpMethod.Post, "/setup/unlock", peer, hostName, new { key = await NewKey() }, headers);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, unlock.StatusCode);
        Assert.False(unlock.Headers.Contains("Set-Cookie"));
    }

    [Fact]
    public async Task The_right_key_gives_a_cookie_and_works_again_after_a_closed_browser()
    {
        var key = await NewKey();
        var host = Host();
        Assert.Equal(HttpStatusCode.Unauthorized, await Show("without a cookie", Get(host, "/setup/unlock")));

        var first = await Unlock(host, key);
        var again = await Unlock(host, " " + key.Replace("-", "").ToLowerInvariant());

        Assert.Equal(HttpStatusCode.NoContent, first.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, again.StatusCode);
        var header = Assert.Single(first.Headers.GetValues("Set-Cookie")).ToLowerInvariant();
        Assert.Contains("httponly", header);
        Assert.Contains("samesite=strict", header);
        Assert.Contains("path=/setup", header);
        Assert.Contains("max-age=3600", header);
        Assert.Equal(HttpStatusCode.NoContent, await Show("with the cookie", UseCookie(host, Cookie(first))));
        Assert.DoesNotContain(log.Lines, l => l.Contains(key, StringComparison.OrdinalIgnoreCase) || l.Contains(key.Replace("-", ""), StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task A_changed_cookie_an_old_cookie_and_a_cookie_of_an_older_epoch_are_refused()
    {
        var key = await NewKey();
        var host = Host();
        var cookie = Cookie(await Unlock(host, key));

        var middle = cookie.Length / 2;
        var changed = cookie[..middle] + (cookie[middle] == 'A' ? 'B' : 'A') + cookie[(middle + 1)..];
        Assert.Equal(HttpStatusCode.Unauthorized, (await UseCookie(host, changed)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await UseCookie(host, "tatl_setup=nonsense")).StatusCode);

        time.Advance(TimeSpan.FromMinutes(61));
        Assert.Equal(HttpStatusCode.Unauthorized, (await UseCookie(host, cookie)).StatusCode);

        var fresh = Cookie(await Unlock(host, key));
        await NewKey();
        Assert.Equal(HttpStatusCode.Unauthorized, await Show("cookie of an older epoch", UseCookie(host, fresh)));
    }

    [Fact]
    public async Task Five_wrong_keys_lock_one_address_for_a_growing_time()
    {
        var key = await NewKey();
        var host = Host();

        for (var i = 0; i < 4; i++)
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await Unlock(host, "wrong")).StatusCode);
        }

        var fifth = await Unlock(host, "wrong");
        Assert.Equal(HttpStatusCode.TooManyRequests, fifth.StatusCode);
        Assert.Equal(TimeSpan.FromMinutes(1), fifth.Headers.RetryAfter!.Delta);
        Assert.Equal(HttpStatusCode.TooManyRequests, await Show("right key while locked", Unlock(host, key)));
        Assert.Equal(HttpStatusCode.NoContent, (await Unlock(host, key, "192.168.1.21")).StatusCode);

        time.Advance(TimeSpan.FromMinutes(1));
        for (var i = 0; i < 4; i++)
        {
            Assert.Equal(HttpStatusCode.BadRequest, (await Unlock(host, "wrong")).StatusCode);
        }

        Assert.Equal(TimeSpan.FromMinutes(2), (await Unlock(host, "wrong")).Headers.RetryAfter!.Delta);
        time.Advance(TimeSpan.FromMinutes(2));
        Assert.Equal(HttpStatusCode.NoContent, (await Unlock(host, key)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Unlock(host, "wrong")).StatusCode);
    }

    [Fact]
    public async Task A_key_that_is_empty_too_old_or_not_there_is_refused_with_what_to_do()
    {
        var host = Host();
        Assert.Equal(HttpStatusCode.Gone, await Show("no key was made", Unlock(host, "ABCD")));
        Assert.Equal(HttpStatusCode.BadRequest, await Show("empty key", Unlock(host, " ")));

        var key = await NewKey();
        time.Advance(TimeSpan.FromHours(24));

        var old = await Unlock(host, key);
        Assert.Equal(HttpStatusCode.Gone, old.StatusCode);
        Assert.Contains("tatl-setup", await old.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task An_unlock_from_another_origin_is_refused()
    {
        var key = await NewKey();
        var host = Host();

        var foreign = await Send(host, HttpMethod.Post, "/setup/unlock", body: new { key }, headers: ("Origin", "http://evil.example.com"));
        var own = await Send(host, HttpMethod.Post, "/setup/unlock", body: new { key }, headers: ("Origin", $"http://{Machine}"));

        Assert.Equal(HttpStatusCode.Forbidden, foreign.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, own.StatusCode);
    }

    [Fact]
    public async Task After_the_end_only_the_proxy_and_loopback_reach_Tatl_and_the_key_and_the_cookie_are_dead()
    {
        var key = await NewKey();
        await Save((ServerSettingNames.PublicHost, Name), (ServerSettingNames.KnownProxy, Proxy), (ServerSettingNames.GitHubClientId, "stored-id"));
        var host = Host();
        var cookie = Cookie(await Unlock(host, key));

        await Complete(host);

        foreach (var path in new[] { "/", "/setup", "/api/me", "/health", "/setup.css" })
        {
            var refused = await Get(host, path);
            Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
            Assert.Empty(await refused.Content.ReadAsStringAsync());
        }

        Assert.Equal(HttpStatusCode.Forbidden, await Show("after the end, direct visit with the cookie", UseCookie(host, cookie)));
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/", Public, Name)).StatusCode);
        Assert.Equal("index.html", await (await Get(host, "/", Proxy, Name, ("X-Forwarded-Proto", "https"))).Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.Unauthorized, await Show("after the end, proxy GET /api/me", Get(host, "/api/me", Proxy, Name, ("X-Forwarded-For", Public))));
        Assert.Equal(HttpStatusCode.NotFound, await Show("after the end, proxy GET /setup", Get(host, "/setup", Proxy, Name)));
        Assert.Equal(HttpStatusCode.NotFound, (await Get(host, "/setup.html", Proxy, Name)).StatusCode);
        var unlock = await Send(host, HttpMethod.Post, "/setup/unlock", Proxy, Name, new { key });
        Assert.Equal(HttpStatusCode.NotFound, unlock.StatusCode);
        Assert.False(unlock.Headers.Contains("Set-Cookie"));
        Assert.Equal(HttpStatusCode.NotFound, (await Get(host, "/setup/unlock", Proxy, Name, ("Cookie", cookie))).StatusCode);
        var health = await Get(host, "/health", Loopback, "127.0.0.1:8080");
        Assert.Contains("\"status\"", await health.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest, (await Get(host, "/", Proxy, Machine)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Get(host, "/", Loopback, "evil.example.com")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/", Loopback, "localhost")).StatusCode);
    }

    [Fact]
    public async Task While_it_is_open_the_address_of_the_machine_is_a_valid_host_next_to_the_public_name()
    {
        await Save((ServerSettingNames.PublicHost, Name), (ServerSettingNames.KnownProxy, Proxy));
        var host = Host();

        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/setup")).StatusCode);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Get(host, "/", Proxy, Name)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Get(host, "/setup", Lan, "evil.example.com")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Get(host, "/setup", Lan, "192.168.1.99")).StatusCode);
    }

    [Fact]
    public async Task A_proxy_that_was_saved_after_the_start_passes_a_closed_setup()
    {
        var host = Host();
        host.CreateClient();
        await Save((ServerSettingNames.KnownProxy, Proxy));

        await Complete(host);

        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/", Proxy, Name)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/", Lan, Name)).StatusCode);
    }

    [Fact]
    public async Task A_new_key_opens_the_setup_again_and_the_machine_address_is_valid()
    {
        await Save((ServerSettingNames.PublicHost, Name), (ServerSettingNames.KnownProxy, Proxy));
        var host = Host();
        await Complete(host);
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/setup")).StatusCode);

        var key = await NewKey();
        time.Advance(SetupMode.CacheFor);

        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/setup")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await Unlock(host, key)).StatusCode);
    }

    [Theory]
    [InlineData(false, null)]
    [InlineData(false, "env-id")]
    [InlineData(true, "env-id")]
    public async Task An_install_with_an_env_file_has_no_setup_and_refuses_nobody(bool enabled, string? clientId)
    {
        var key = await NewKey();
        var host = Host(enabled, clientId);

        foreach (var peer in new[] { Lan, Public })
        {
            var page = await Page(host, "/", peer);
            Assert.Equal(HttpStatusCode.OK, page.StatusCode);
            Assert.Equal("index.html", await page.Content.ReadAsStringAsync());
            Assert.Equal(HttpStatusCode.NotFound, (await Get(host, "/setup", peer)).StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, (await Unlock(host, key, peer)).StatusCode);
            Assert.Equal(HttpStatusCode.Unauthorized, (await Get(host, "/api/me", peer)).StatusCode);
        }

        Assert.False(await host.Services.GetRequiredService<SetupMode>().IsOpen(default));
    }

    [Fact]
    public async Task A_database_that_is_down_keeps_the_setup_closed()
    {
        var host = Host(database: "Host=127.0.0.1;Port=1;Database=tatl;Username=u;Password=p");

        Assert.False(await host.Services.GetRequiredService<SetupMode>().IsOpen(default));
        Assert.Equal(HttpStatusCode.Forbidden, await Show("database down, direct visit", Page(host, "/")));
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/setup")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Unlock(host, "ABCD", Loopback)).StatusCode);
        Assert.Contains(log.Lines, l => l.Contains("The setup state cannot be read"));
    }

    [Fact]
    public async Task A_database_that_never_answers_keeps_the_setup_closed()
    {
        var host = Host(settings: _ => new Silent());

        Assert.False(await host.Services.GetRequiredService<SetupMode>().IsOpen(default).WaitAsync(TimeSpan.FromSeconds(30)));
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/setup")).StatusCode);
    }

    [Fact]
    public async Task A_database_that_fails_during_an_open_setup_gives_a_reason()
    {
        var key = await NewKey();
        var host = Host();
        var cookie = Cookie(await Unlock(host, key));

        database.Down = true;

        Assert.Equal(HttpStatusCode.ServiceUnavailable, await Show("unlock, database fails", Unlock(host, key)));
        var used = await UseCookie(host, cookie);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, used.StatusCode);
        Assert.Contains("cannot reach its database", await used.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task A_read_that_ran_into_the_time_limit_is_cached_from_its_end()
    {
        var reads = 0;
        var host = Host(settings: _ => new Scripted
        {
            OnSetup = _ =>
            {
                reads++;
                time.Advance(SetupMode.CacheFor);
                throw new TimeoutException("The database hangs.");
            },
        });
        var mode = host.Services.GetRequiredService<SetupMode>();

        Assert.False(await mode.IsOpen(default));
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/setup")).StatusCode);

        Assert.Equal(1, reads);
    }

    [Fact]
    public async Task A_read_that_takes_too_long_is_cancelled()
    {
        var cancelled = new TaskCompletionSource();
        var host = Host(settings: _ => new Scripted
        {
            OnSetup = async ct =>
            {
                ct.Register(() => cancelled.SetResult());
                await Task.Delay(Timeout.Infinite, ct);
                return new SetupState(false, "1", null);
            },
        });

        Assert.False(await host.Services.GetRequiredService<SetupMode>().IsOpen(default).WaitAsync(TimeSpan.FromSeconds(30)));

        await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }

    [Fact]
    public async Task A_read_that_started_before_the_end_of_the_setup_is_not_cached()
    {
        var first = new TaskCompletionSource<SetupState>();
        var done = false;
        var host = Host(settings: _ => new Scripted
        {
            OnSetup = _ => done ? Task.FromResult(new SetupState(true, "2", null)) : first.Task,
        });
        var mode = host.Services.GetRequiredService<SetupMode>();
        var slow = mode.IsOpen(default);

        done = true;
        mode.Invalidate();
        first.SetResult(new SetupState(false, "1", null));

        Assert.True(await slow);
        Assert.False(await mode.IsOpen(default));
    }

    [Fact]
    public async Task Parallel_requests_of_one_address_try_no_more_than_five_keys()
    {
        var checks = 0;
        var release = new TaskCompletionSource<SetupKeyResult>(TaskCreationOptions.RunContinuationsAsynchronously);
        var host = Host(settings: _ => new Scripted
        {
            OnCheckKey = () =>
            {
                Interlocked.Increment(ref checks);
                return release.Task;
            },
        });

        var burst = Enumerable.Range(0, 20).Select(_ => Unlock(host, "wrong")).ToList();
        while (burst.Count(t => t.IsCompleted) < 15)
        {
            await Task.WhenAny(burst.Where(t => !t.IsCompleted));
        }

        release.SetResult(SetupKeyResult.Wrong);
        var answers = await Task.WhenAll(burst);

        Assert.Equal(5, checks);
        Assert.All(answers, a => Assert.Contains(a.StatusCode, new[] { HttpStatusCode.TooManyRequests, HttpStatusCode.BadRequest }));
    }

    [Fact]
    public async Task A_database_failure_and_an_old_key_do_not_count_as_wrong_keys()
    {
        var key = await NewKey();
        var host = Host();
        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/setup")).StatusCode);

        database.Down = true;
        for (var i = 0; i < 6; i++)
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Unlock(host, key)).StatusCode);
        }

        database.Down = false;
        Assert.Equal(HttpStatusCode.NoContent, (await Unlock(host, key)).StatusCode);

        time.Advance(TimeSpan.FromHours(24));
        for (var i = 0; i < 6; i++)
        {
            Assert.Equal(HttpStatusCode.Gone, (await Unlock(host, key)).StatusCode);
        }
    }

    [Fact]
    public async Task A_saved_proxy_that_changes_after_the_start_replaces_the_old_one()
    {
        const string next = "10.0.0.207";
        await Save((ServerSettingNames.KnownProxy, Proxy));
        var host = Host();
        host.CreateClient();
        await Save((ServerSettingNames.KnownProxy, next));

        await Complete(host);

        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/", next, Name)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/", Proxy, Name)).StatusCode);
    }

    [Fact]
    public async Task The_proxy_of_the_start_still_passes_when_the_database_fails_later()
    {
        await Save((ServerSettingNames.KnownProxy, Proxy));
        var host = Host();
        await Complete(host);

        database.Down = true;

        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/", Proxy, Name)).StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, (await Get(host, "/", Lan, Name)).StatusCode);
    }

    [Theory]
    [InlineData("xn--mller-kva.example")]
    [InlineData("m\u00fcller.example")]
    public async Task A_public_name_with_other_letters_is_a_valid_host(string saved)
    {
        await Save((ServerSettingNames.PublicHost, saved), (ServerSettingNames.KnownProxy, Proxy));
        var host = Host();
        await Complete(host);

        Assert.Equal(HttpStatusCode.OK, (await Get(host, "/", Proxy, "xn--mller-kva.example")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Get(host, "/", Proxy, "xn--mller-kva.invalid")).StatusCode);
    }

    [Fact]
    public async Task A_failure_of_a_protected_endpoint_is_not_reported_as_a_database_failure()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddDataProtection().UseEphemeralDataProtectionProvider();
        builder.Services.AddSingleton<TimeProvider>(time);
        builder.Services.AddSingleton<SetupMode>();
        builder.Services.AddSingleton<SetupLockout>();
        builder.Services.AddScoped<IServerSettings>(_ => new Scripted());
        await using var app = builder.Build();
        app.MapSetupUnlock();
        app.MapGet("/setup/fail", IResult () => throw new InvalidOperationException("A bug.")).RequireSetupCookie();
        await app.StartAsync();
        var client = app.GetTestClient();
        var cookie = Cookie(await client.PostAsJsonAsync("/setup/unlock", new { key = "right" }));
        using var request = new HttpRequestMessage(HttpMethod.Get, "/setup/fail");
        request.Headers.Add("Cookie", cookie);

        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() => client.SendAsync(request));

        Assert.Equal("A bug.", failure.Message);
    }
}
