using Microsoft.AspNetCore.Hosting;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;

namespace Tatl.Host.Tests;

public class AuthTests
{
    private static WebApplicationFactory<Program> Host(string environment = "Development", bool fakeLogin = true) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment(environment)
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", fakeLogin.ToString()));

    private static HttpClient Client(WebApplicationFactory<Program> host) =>
        // The auth cookie is Secure, so the client must use https.
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private static Task<HttpResponseMessage> SignIn(HttpClient client, string userId, string name = "someone") =>
        client.GetAsync($"/.auth/login/github?userId={userId}&userDetails={name}");

    [Fact]
    public async Task Anonymous_api_call_is_401_and_me_is_401()
    {
        using var host = Host();
        var client = Client(host);

        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/me")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/.auth/me")).StatusCode);
    }

    [Fact]
    public async Task Signed_in_user_not_on_the_list_is_403()
    {
        using var host = Host();
        var client = Client(host);
        await SignIn(client, "3");

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/me")).StatusCode);
    }

    [Fact]
    public async Task Listed_user_gets_provider_and_user_id()
    {
        using var host = Host();
        var client = Client(host);
        await SignIn(client, "1", "ada");

        var response = await client.GetAsync("/api/me");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("github", body.GetProperty("provider").GetString());
        Assert.Equal("1", body.GetProperty("userId").GetString());

        var me = await (await client.GetAsync("/.auth/me")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("ada", me.GetProperty("displayName").GetString());
    }

    [Fact]
    public async Task Matching_login_name_with_another_numeric_id_is_403()
    {
        using var host = Host();
        var client = Client(host);
        await SignIn(client, "99", "github:1");

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/me")).StatusCode);
    }

    [Fact]
    public async Task Auth_cookie_is_http_only_secure_and_lax()
    {
        using var host = Host();
        var response = await SignIn(Client(host), "1");

        var cookie = Assert.Single(response.Headers.GetValues("Set-Cookie"), c => c.StartsWith("__Host-tatl.auth="));
        Assert.Contains("httponly", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=lax", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("path=/", cookie, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("domain=", cookie, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Logout_ends_the_session()
    {
        using var host = Host();
        var client = Client(host);
        await SignIn(client, "1");
        await client.PostAsync("/.auth/logout", null);

        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/me")).StatusCode);
    }

    [Fact]
    public async Task Login_without_credentials_or_fake_login_is_404()
    {
        using var host = Host(fakeLogin: false);

        Assert.Equal(HttpStatusCode.NotFound, (await Client(host).GetAsync("/.auth/login/github")).StatusCode);
    }

    [Fact]
    public void Fake_login_outside_development_stops_startup()
    {
        using var host = Host(environment: "Production");

        Assert.Throws<InvalidOperationException>(() => host.CreateClient());
    }
}
