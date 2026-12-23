using System.Net;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>
/// The GitHub picture of a user, served from our own address, so that the browser does not contact GitHub.
/// A person gets their own picture. An admin also gets the picture of a user in the list (active or blocked)
/// and of an open access request. Every other case and every failure is 404.
/// </summary>
public static class TatlAvatars
{
    public static void AddTatlAvatars(this WebApplicationBuilder builder)
    {
        builder.Services.AddHttpClient(GitHubPictures.ClientName)
            .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false });
        builder.Services.AddSingleton<GitHubPictures>();
    }

    public static void MapTatlAvatars(this WebApplication app)
    {
        app.MapGet("/api/avatars/github/{userId}", async (string userId, HttpContext context, UserAccess users, GitHubPictures pictures) =>
        {
            if (!GitHubPictures.IsUserId(userId) || !await MaySee(context, users, userId)
                || await pictures.Get(userId) is not { } picture)
            {
                return Results.NotFound();
            }

            context.Response.Headers.CacheControl = "private, max-age=86400";
            context.Response.Headers.XContentTypeOptions = "nosniff";
            return Results.Bytes(picture.Bytes, picture.ContentType);
        }).RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    private static async Task<bool> MaySee(HttpContext context, UserAccess users, string userId)
    {
        var caller = context.Caller();
        if (caller.Provider == TatlAuth.GitHubProvider && caller.UserId == userId)
        {
            return true;
        }

        return users.IsAdmin(caller)
            && context.RequestServices.GetService<IUserStore>() is { } store
            && await store.Get(TatlAuth.GitHubProvider, userId, context.RequestAborted)
                is { Status: UserStatus.Active or UserStatus.Blocked or UserStatus.Requested };
    }
}

/// <summary>
/// Reads pictures from GitHub and keeps them in memory: at most <see cref="MaxKept"/>, a picture for <see cref="KeepPicture"/>,
/// a failure for <see cref="KeepFailure"/>. The host name is fixed and a redirect may not leave it.
/// </summary>
public sealed class GitHubPictures(IHttpClientFactory clients, TimeProvider time, ILogger<GitHubPictures> log)
{
    public const string ClientName = "github-avatars";
    public const int MaxBytes = 1024 * 1024;
    public const int MaxKept = 200;
    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);
    public static readonly TimeSpan KeepPicture = TimeSpan.FromHours(24);
    public static readonly TimeSpan KeepFailure = TimeSpan.FromMinutes(10);

    private const string Host = "avatars.githubusercontent.com";
    private const int MaxRedirects = 3;
    private static readonly string[] ContentTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];

    public sealed record Picture(byte[] Bytes, string ContentType);

    private readonly Lock gate = new();
    private readonly Dictionary<string, (Picture? Picture, DateTimeOffset Until)> kept = [];

    public static bool IsUserId(string value) => value.Length is > 0 and <= 20 && value.All(char.IsAsciiDigit);

    /// <summary>The picture, or null after a failure. It takes no token of the caller: a caller that leaves must not look like a failure of GitHub.</summary>
    public async Task<Picture?> Get(string userId)
    {
        if (!IsUserId(userId))
        {
            throw new ArgumentException("A GitHub user id has digits only.", nameof(userId));
        }

        lock (gate)
        {
            if (kept.TryGetValue(userId, out var hit) && hit.Until > time.GetUtcNow())
            {
                return hit.Picture;
            }
        }

        var picture = await Read(userId);
        Keep(userId, picture);
        return picture;
    }

    private void Keep(string userId, Picture? picture)
    {
        var now = time.GetUtcNow();
        lock (gate)
        {
            if (kept.Count >= MaxKept && !kept.ContainsKey(userId))
            {
                // The entry that ends first goes: an ended one, else a failure or the oldest picture.
                kept.Remove(kept.MinBy(e => e.Value.Until).Key);
            }

            kept[userId] = (picture, now + (picture is null ? KeepFailure : KeepPicture));
        }
    }

    private async Task<Picture?> Read(string userId)
    {
        using var timeout = new CancellationTokenSource(Timeout, time);
        try
        {
            using var client = clients.CreateClient(ClientName);
            var address = new Uri($"https://{Host}/u/{userId}?s=96&v=4");
            for (var redirects = 0; redirects <= MaxRedirects; redirects++)
            {
                using var response = await client.GetAsync(address, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
                if (response.StatusCode is HttpStatusCode.Moved or HttpStatusCode.Found or HttpStatusCode.SeeOther
                        or HttpStatusCode.TemporaryRedirect or HttpStatusCode.PermanentRedirect
                    && response.Headers.Location is { } location)
                {
                    address = new Uri(address, location);
                    if (address.Scheme != Uri.UriSchemeHttps || address.Host != Host || !address.IsDefaultPort)
                    {
                        break;
                    }

                    continue;
                }

                var type = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
                if (response.StatusCode != HttpStatusCode.OK || !ContentTypes.Contains(type) || response.Content.Headers.ContentLength > MaxBytes)
                {
                    break;
                }

                // The length header can be absent or wrong, so the read stops one byte after the limit.
                var buffer = new byte[MaxBytes + 1];
                await using var body = await response.Content.ReadAsStreamAsync(timeout.Token);
                var length = await body.ReadAtLeastAsync(buffer, buffer.Length, throwOnEndOfStream: false, timeout.Token);
                if (length > MaxBytes)
                {
                    break;
                }

                return new Picture(buffer[..length], type!);
            }

            log.LogWarning("GitHub gave no usable picture for user {UserId}.", userId);
        }
        catch (Exception e) when (e is HttpRequestException or IOException or OperationCanceledException or UriFormatException)
        {
            log.LogWarning(e, "Could not read the picture of user {UserId} from GitHub.", userId);
        }

        return null;
    }
}
