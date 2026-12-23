using System.Net;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Time.Testing;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class AvatarTests(Xunit.Abstractions.ITestOutputHelper output)
{
    private sealed class GitHub : HttpMessageHandler
    {
        public List<Uri> Calls { get; } = [];
        public Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> Answer { get; set; } =
            (_, _) => Task.FromResult(Image([1, 2, 3]));

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            lock (Calls) Calls.Add(request.RequestUri!);
            return Answer(request, cancellationToken);
        }
    }

    private static HttpResponseMessage Image(byte[] bytes, string type = "image/png")
    {
        var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = MediaTypeHeaderValue.Parse(type);
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = content };
    }

    /// <summary>A body without a Content-Length header.</summary>
    private sealed class Unsized(int length) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) => stream.WriteAsync(new byte[length]).AsTask();
        protected override bool TryComputeLength(out long size) { size = 0; return false; }
    }

    private static HttpResponseMessage Redirect(string location) =>
        new(HttpStatusCode.Found) { Headers = { Location = new Uri(location, UriKind.RelativeOrAbsolute) } };

    private readonly GitHub github = new();
    private readonly FakeTimeProvider time = new(DateTimeOffset.UtcNow);

    /// <summary>User 1 is the admin, 2 a user, 3 blocked, 4 asks for access, 5 is declined.</summary>
    private WebApplicationFactory<Program> Host(string? extraUser = null)
    {
        var users = new MemoryUsers();
        users.Rows.AddRange(new[] { UserStatus.Active, UserStatus.Active, UserStatus.Blocked, UserStatus.Requested, UserStatus.Declined }
            .Select((status, i) => new AppUser("github", $"{i + 1}", null, null, i == 0 ? UserRole.Admin : UserRole.User, status, DateTimeOffset.UnixEpoch)));
        if (extraUser is not null) users.Rows.Add(new AppUser("github", extraUser, null, null, UserRole.User, UserStatus.Active, DateTimeOffset.UnixEpoch));
        return new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(s =>
            {
                s.AddSingleton<IUserStore>(users);
                s.AddSingleton<TimeProvider>(time);
                s.AddHttpClient(GitHubPictures.ClientName).ConfigurePrimaryHttpMessageHandler(() => github);
            }));
    }

    private static HttpClient Client(WebApplicationFactory<Program> host) =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private static async Task<HttpClient> SignedIn(WebApplicationFactory<Program> host, string userId)
    {
        var client = Client(host);
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private static Task<HttpResponseMessage> Picture(HttpClient client, string userId) => client.GetAsync($"/api/avatars/github/{userId}");

    private static async Task<HttpStatusCode> Status(HttpClient client, string userId) => (await Picture(client, userId)).StatusCode;

    [Fact]
    public async Task A_person_gets_their_own_picture_from_our_address()
    {
        using var host = Host();
        var response = await Picture(await SignedIn(host, "2"), "2");

        output.WriteLine($"GET /api/avatars/github/2 -> {(int)response.StatusCode}\n{response.Headers}{response.Content.Headers}");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal([1, 2, 3], await response.Content.ReadAsByteArrayAsync());
        Assert.Equal("image/png", response.Content.Headers.ContentType?.ToString());
        Assert.Equal("nosniff", Assert.Single(response.Headers.GetValues("X-Content-Type-Options")));
        Assert.Equal("max-age=86400, private", response.Headers.CacheControl?.ToString());
        Assert.Equal("default-src 'self'; frame-ancestors 'none'", Assert.Single(response.Headers.GetValues("Content-Security-Policy")));
        Assert.Equal("https://avatars.githubusercontent.com/u/2?s=96&v=4", Assert.Single(github.Calls).AbsoluteUri);
    }

    [Theory]
    [InlineData("2", HttpStatusCode.OK)]       // active
    [InlineData("3", HttpStatusCode.OK)]       // blocked
    [InlineData("4", HttpStatusCode.OK)]       // open request
    [InlineData("5", HttpStatusCode.NotFound)] // declined
    [InlineData("6", HttpStatusCode.NotFound)] // unknown
    public async Task An_admin_gets_the_picture_of_the_list_and_of_open_requests(string userId, HttpStatusCode expected)
    {
        using var host = Host();

        Assert.Equal(expected, await Status(await SignedIn(host, "1"), userId));
        Assert.Equal(expected == HttpStatusCode.OK ? 1 : 0, github.Calls.Count);
    }

    [Fact]
    public async Task A_user_gets_404_for_another_also_when_the_picture_is_kept()
    {
        using var host = Host();
        var user = await SignedIn(host, "2");

        Assert.Equal(HttpStatusCode.NotFound, await Status(user, "1"));
        Assert.Empty(github.Calls);

        Assert.Equal(HttpStatusCode.OK, await Status(await SignedIn(host, "1"), "1"));
        Assert.Equal(HttpStatusCode.NotFound, await Status(user, "1"));
    }

    [Fact]
    public async Task Without_access_there_is_no_picture()
    {
        using var host = Host();

        Assert.Equal(HttpStatusCode.Unauthorized, await Status(Client(host), "2"));
        Assert.Equal(HttpStatusCode.Forbidden, await Status(await SignedIn(host, "3"), "3"));
        Assert.Empty(github.Calls);
    }

    [Theory]
    [InlineData("abc")]
    [InlineData("2a")]
    [InlineData("%D9%A2")] // an Arabic-Indic digit
    [InlineData("123456789012345678901")]
    public async Task A_bad_id_is_404_without_a_call(string userId)
    {
        using var host = Host(extraUser: Uri.UnescapeDataString(userId));

        // As admin, and as the person who has this id.
        Assert.Equal(HttpStatusCode.NotFound, await Status(await SignedIn(host, "1"), userId));
        Assert.Equal(HttpStatusCode.NotFound, await Status(await SignedIn(host, userId), userId));
        Assert.Empty(github.Calls);
    }

    [Theory]
    [InlineData("image/jpeg")]
    [InlineData("image/gif")]
    [InlineData("image/webp")]
    public async Task An_image_type_is_passed_on(string type)
    {
        github.Answer = (_, _) => Task.FromResult(Image([1], type));
        using var host = Host();

        var response = await Picture(await SignedIn(host, "2"), "2");

        Assert.Equal(type, response.Content.Headers.ContentType?.ToString());
    }

    [Theory]
    [InlineData("type")]
    [InlineData("no type")]
    [InlineData("status")]
    [InlineData("too large")]
    [InlineData("too large without a length")]
    [InlineData("network")]
    [InlineData("redirect to another host")]
    [InlineData("redirect to http")]
    [InlineData("redirect loop")]
    public async Task A_failure_at_GitHub_is_404(string failure)
    {
        github.Answer = (_, _) => Task.FromResult(failure switch
        {
            "type" => Image([1], "image/svg+xml"),
            "no type" => new HttpResponseMessage { Content = new ByteArrayContent([1]) },
            "status" => new HttpResponseMessage(HttpStatusCode.InternalServerError),
            "too large" => Image(new byte[GitHubPictures.MaxBytes + 1]),
            "too large without a length" => new HttpResponseMessage
            {
                Content = new Unsized(GitHubPictures.MaxBytes + 1) { Headers = { ContentType = new("image/png") } },
            },
            "network" => throw new HttpRequestException("no route"),
            "redirect to another host" => Redirect("https://example.com/u/2"),
            "redirect to http" => Redirect("http://avatars.githubusercontent.com/u/2"),
            _ => Redirect("/u/2"),
        });
        using var host = Host();

        Assert.Equal(HttpStatusCode.NotFound, await Status(await SignedIn(host, "2"), "2"));
        Assert.All(github.Calls, u => Assert.Equal(("https", "avatars.githubusercontent.com"), (u.Scheme, u.Host)));
        Assert.Equal(failure == "redirect loop" ? 4 : 1, github.Calls.Count);
    }

    [Fact]
    public async Task A_picture_of_exactly_the_limit_and_a_redirect_on_the_same_host_are_taken()
    {
        github.Answer = (request, _) => Task.FromResult(request.RequestUri!.AbsolutePath == "/u/2"
            ? Redirect("/in/2")
            : Image(new byte[GitHubPictures.MaxBytes]));
        using var host = Host();

        var response = await Picture(await SignedIn(host, "2"), "2");

        Assert.Equal(GitHubPictures.MaxBytes, (await response.Content.ReadAsByteArrayAsync()).Length);
        Assert.Equal(2, github.Calls.Count);
    }

    [Fact]
    public async Task A_GitHub_that_does_not_answer_is_404_after_5_seconds()
    {
        var called = new TaskCompletionSource();
        github.Answer = async (_, ct) =>
        {
            called.SetResult();
            await Task.Delay(System.Threading.Timeout.Infinite, ct);
            return Image([1]);
        };
        using var host = Host();
        var request = Picture(await SignedIn(host, "2"), "2");
        await called.Task.WaitAsync(TimeSpan.FromSeconds(30));

        time.Advance(TimeSpan.FromSeconds(4.9));
        Assert.False(request.IsCompleted);
        time.Advance(TimeSpan.FromSeconds(0.1));

        Assert.Equal(HttpStatusCode.NotFound, (await request.WaitAsync(TimeSpan.FromSeconds(30))).StatusCode);
    }

    [Fact]
    public async Task A_picture_is_kept_for_24_hours_and_a_failure_for_10_minutes()
    {
        using var host = Host();
        var pictures = host.Services.GetRequiredService<GitHubPictures>();

        Assert.NotNull(await pictures.Get("2"));
        time.Advance(GitHubPictures.KeepPicture - TimeSpan.FromSeconds(1));
        Assert.NotNull(await pictures.Get("2"));
        Assert.Single(github.Calls);
        time.Advance(TimeSpan.FromSeconds(1));
        Assert.NotNull(await pictures.Get("2"));
        Assert.Equal(2, github.Calls.Count);

        github.Answer = (_, _) => Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
        Assert.Null(await pictures.Get("3"));
        time.Advance(GitHubPictures.KeepFailure - TimeSpan.FromSeconds(1));
        Assert.Null(await pictures.Get("3"));
        Assert.Equal(3, github.Calls.Count);
        time.Advance(TimeSpan.FromSeconds(1));
        Assert.Null(await pictures.Get("3"));
        Assert.Equal(4, github.Calls.Count);
    }

    [Fact]
    public async Task At_most_200_pictures_are_kept()
    {
        using var host = Host();
        var pictures = host.Services.GetRequiredService<GitHubPictures>();
        for (var i = 1; i <= GitHubPictures.MaxKept + 1; i++)
        {
            await pictures.Get($"{i}");
            time.Advance(TimeSpan.FromSeconds(1));
        }

        github.Calls.Clear();
        await pictures.Get("2");
        Assert.Empty(github.Calls);
        await pictures.Get("1"); // the oldest one made room
        Assert.Single(github.Calls);
    }
}
