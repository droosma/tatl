using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Tatl.Host.Tests;

public class EdgeTests
{
    /// <summary>The in-memory server has no remote address. The X-Test-Remote header sets one (default 127.0.0.1).</summary>
    private sealed class RemoteFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, n) =>
            {
                context.Connection.RemoteIpAddress = IPAddress.Parse(context.Request.Headers["X-Test-Remote"].FirstOrDefault() ?? "127.0.0.1");
                context.Request.Headers.Remove("X-Test-Remote");
                return n();
            });
            next(app);
        };
    }

    private static WebApplicationFactory<Program> Host(bool fakeLogin = false, params string[] proxies) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseEnvironment("Development")
                .UseSetting("Auth:AllowedUsers", "github:1")
                .UseSetting("Auth:FakeLogin:Enabled", fakeLogin.ToString())
                .UseSetting("Auth:GitHub:ClientId", "id")
                .UseSetting("Auth:GitHub:ClientSecret", "secret")
                .ConfigureServices(s => s.AddSingleton<IStartupFilter, RemoteFilter>());
            for (var i = 0; i < proxies.Length; i++)
            {
                builder.UseSetting($"ForwardedHeaders:KnownProxies:{i}", proxies[i]);
            }
        });

    private static HttpClient Client(WebApplicationFactory<Program> host) =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("http://localhost"), AllowAutoRedirect = false });

    private static HttpRequestMessage Get(string url, params (string, string)[] headers)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, url);
        foreach (var (name, value) in headers)
        {
            request.Headers.Add(name, value);
        }

        return request;
    }

    [Fact]
    public async Task Github_challenge_uses_https_behind_a_known_proxy()
    {
        using var host = Host();
        var client = Client(host);

        var plain = await client.SendAsync(Get("/.auth/login/github"));
        var forwarded = await client.SendAsync(Get("/.auth/login/github", ("X-Forwarded-Proto", "https")));

        Assert.Contains("redirect_uri=http%3A%2F%2F", plain.Headers.Location!.ToString());
        Assert.Contains("redirect_uri=https%3A%2F%2F", forwarded.Headers.Location!.ToString());
    }

    [Fact]
    public async Task Installer_env_key_makes_the_proxy_trusted()
    {
        // The key exactly as tatl-install.sh writes it into /etc/tatl/tatl.env. The prefix keeps other parallel hosts from reading it.
        const string name = "TATLEDGETEST_ForwardedHeaders__KnownProxies__0";
        Environment.SetEnvironmentVariable(name, "10.0.0.206");
        try
        {
            using var host = Host().WithWebHostBuilder(b => b.ConfigureAppConfiguration(c => c.AddEnvironmentVariables("TATLEDGETEST_")));
            var response = await Client(host).SendAsync(Get("/.auth/login/github", ("X-Forwarded-Proto", "https"), ("X-Test-Remote", "10.0.0.206")));

            Assert.Contains("redirect_uri=https%3A%2F%2F", response.Headers.Location!.ToString());
        }
        finally
        {
            Environment.SetEnvironmentVariable(name, null);
        }
    }

    [Fact]
    public async Task Forwarded_headers_from_an_unknown_remote_are_ignored()
    {
        using var host = Host();
        var response = await Client(host).SendAsync(Get("/.auth/login/github", ("X-Forwarded-Proto", "https"), ("X-Test-Remote", "203.0.113.9")));

        Assert.Contains("redirect_uri=http%3A%2F%2F", response.Headers.Location!.ToString());
    }

    [Fact]
    public void Null_remote_address_is_not_local_outside_the_test_server()
    {
        var services = new ServiceCollection().AddSingleton<Microsoft.AspNetCore.Hosting.Server.IServer, FakeKestrel>().BuildServiceProvider();
        var context = new Microsoft.AspNetCore.Http.DefaultHttpContext { RequestServices = services };

        Assert.False(TatlEdge.IsDirectLoopback(context));
        context.Connection.RemoteIpAddress = IPAddress.Loopback;
        Assert.True(TatlEdge.IsDirectLoopback(context));
    }

    private sealed class FakeKestrel : Microsoft.AspNetCore.Hosting.Server.IServer
    {
        public Microsoft.AspNetCore.Http.Features.IFeatureCollection Features { get; } = new Microsoft.AspNetCore.Http.Features.FeatureCollection();
        public Task StartAsync<T>(Microsoft.AspNetCore.Hosting.Server.IHttpApplication<T> application, CancellationToken ct) where T : notnull => Task.CompletedTask;
        public Task StopAsync(CancellationToken ct) => Task.CompletedTask;
        public void Dispose() { }
    }

    [Fact]
    public async Task Fake_login_works_only_from_loopback_without_forwarded_headers()
    {
        using var host = Host(fakeLogin: true);
        var client = Client(host);

        Assert.Equal(HttpStatusCode.Redirect, (await client.SendAsync(Get("/.auth/login/github?userId=1"))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.SendAsync(Get("/.auth/login/github?userId=1", ("X-Forwarded-For", "127.0.0.1")))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.SendAsync(Get("/.auth/login/github?userId=1", ("X-Forwarded-Host", "x.example")))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.SendAsync(Get("/.auth/login/github?userId=1", ("X-Test-Remote", "203.0.113.9")))).StatusCode);
    }

    [Fact]
    public void Fake_login_with_a_non_loopback_proxy_fails_at_startup()
    {
        using var host = Host(true, "10.0.0.5");
        Assert.Throws<InvalidOperationException>(() => host.CreateClient());
    }

    [Fact]
    public async Task Foreign_origin_is_403_on_every_state_changing_method()
    {
        using var host = Host();
        var client = Client(host);
        var url = $"/api/recordings/{Guid.NewGuid()}/retry";

        foreach (var method in new[] { HttpMethod.Post, HttpMethod.Put, HttpMethod.Patch, HttpMethod.Delete })
        {
            var request = new HttpRequestMessage(method, url);
            request.Headers.Add("Origin", "https://evil.example");
            Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(request)).StatusCode);
        }

        var tus = new HttpRequestMessage(HttpMethod.Post, "/api/uploads");
        tus.Headers.Add("Origin", "https://evil.example");
        Assert.Equal(HttpStatusCode.Forbidden, (await client.SendAsync(tus)).StatusCode);
    }

    [Fact]
    public async Task Same_origin_and_no_origin_pass_the_check()
    {
        using var host = Host();
        var client = Client(host);
        var url = $"/api/recordings/{Guid.NewGuid()}/retry";

        var same = new HttpRequestMessage(HttpMethod.Post, url);
        same.Headers.Add("Origin", "http://localhost");
        var forwarded = new HttpRequestMessage(HttpMethod.Post, url);
        forwarded.Headers.Add("Origin", "https://localhost");
        forwarded.Headers.Add("X-Forwarded-Proto", "https");

        // Not signed in, so the check lets the request through to the 401.
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.SendAsync(same)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.SendAsync(forwarded)).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.PostAsync(url, null)).StatusCode);
    }

    [Theory]
    [InlineData(null, "https", "localhost", true)]
    [InlineData("https://localhost", "https", "localhost", true)]
    [InlineData("https://a.example:8443", "https", "a.example:8443", true)]
    [InlineData("http://localhost", "https", "localhost", false)]
    [InlineData("https://sub.localhost", "https", "localhost", false)]
    [InlineData("null", "https", "localhost", false)]
    public void IsSameOrigin_compares_scheme_and_host(string? origin, string scheme, string host, bool expected)
    {
        var context = new Microsoft.AspNetCore.Http.DefaultHttpContext();
        context.Request.Scheme = scheme;
        context.Request.Host = new Microsoft.AspNetCore.Http.HostString(host);
        if (origin is not null)
        {
            context.Request.Headers.Origin = origin;
        }

        Assert.Equal(expected, TatlEdge.IsSameOrigin(context.Request));
    }

    [Fact]
    public async Task Responses_carry_the_security_headers()
    {
        using var host = Host();
        var response = await Client(host).GetAsync("/health");

        Assert.Equal("default-src 'self'; frame-ancestors 'none'", response.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("same-origin", response.Headers.GetValues("Referrer-Policy").Single());
    }
}
