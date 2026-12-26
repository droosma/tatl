using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Tatl.Core;

namespace Tatl.Adapters;

public sealed class OneDriveOptions
{
    public const string Section = "OneDrive";

    public string ClientId { get; set; } = "";
}

/// <summary>The access tokens, in memory only. One for each sign-in of a person.</summary>
public sealed class OneDriveAccessTokens
{
    private readonly ConcurrentDictionary<(TenantId, DateTimeOffset), (string Token, DateTimeOffset Until)> tokens = new();

    public string? Get(OneDriveConnection connection, DateTimeOffset now) =>
        tokens.TryGetValue((connection.Tenant, connection.SavedAt), out var t) && t.Until > now ? t.Token : null;

    public void Put(OneDriveConnection connection, string token, DateTimeOffset until) =>
        tokens[(connection.Tenant, connection.SavedAt)] = (token, until);

    public void Remove(OneDriveConnection connection) => tokens.TryRemove((connection.Tenant, connection.SavedAt), out _);
}

public sealed class OneDriveClient(
    HttpClient http,
    IOneDriveConnectionStore connections,
    OneDriveAccessTokens accessTokens,
    IOptions<OneDriveOptions> options,
    TimeProvider time,
    ILogger<OneDriveClient> logger) : IOneDrive
{
    public const string Scopes = "Files.ReadWrite.AppFolder offline_access";
    private const string Permission = "Files.ReadWrite.AppFolder";
    private const string Login = "https://login.microsoftonline.com/consumers/oauth2/v2.0/";
    private const string Drive = "https://graph.microsoft.com/v1.0/me/drive/";
    private const string LostSignIn = "signed-out";
    private static readonly TimeSpan Margin = TimeSpan.FromMinutes(1);

    public async Task<DeviceCode> StartSignIn(CancellationToken ct)
    {
        using var answer = await PostForm("devicecode", [("scope", Scopes)], ct);
        if (!answer.Ok) throw Failed(answer, "device code");
        if (answer.Text("device_code") is not { } code || answer.Text("user_code") is not { } userCode
            || !Uri.TryCreate(answer.Text("verification_uri"), UriKind.Absolute, out var address) || address.Scheme != Uri.UriSchemeHttps
            || answer.Number("expires_in") is not { } expires)
        {
            throw Unreadable("device code");
        }

        return new DeviceCode(code, userCode, address, time.GetUtcNow().AddSeconds(expires), TimeSpan.FromSeconds(answer.Number("interval") ?? 5));
    }

    public async Task<SignInResult> PollSignIn(string deviceCode, CancellationToken ct)
    {
        using var answer = await PostForm("token", [("grant_type", "urn:ietf:params:oauth:grant-type:device_code"), ("device_code", deviceCode)], ct);
        if (!answer.Ok)
        {
            return answer.Text("error") switch
            {
                "authorization_pending" => new SignInResult(SignInState.Waiting),
                "slow_down" => new SignInResult(SignInState.SlowDown),
                "authorization_declined" or "access_denied" => new SignInResult(SignInState.Refused),
                "expired_token" or "bad_verification_code" => new SignInResult(SignInState.TooLate),
                _ => throw Failed(answer, "sign-in"),
            };
        }

        if (answer.Text("access_token") is not { } access) throw Unreadable("sign-in");
        if (answer.Text("refresh_token") is not { } refresh || LacksPermission(answer))
        {
            logger.LogWarning("Microsoft did not give the permission that Tatl asked for.");
            throw new OneDriveException(OneDriveFailure.Refused);
        }

        return new SignInResult(SignInState.Done, await AccountName(access, ct), refresh);
    }

    public async Task<SaveResult> Save(TenantId tenant, string name, byte[] content, InboxEntry? earlier, CancellationToken ct)
    {
        var connection = await connections.Get(tenant, ct) ?? throw new OneDriveException(OneDriveFailure.SignedOut);
        var outcome = SaveOutcome.Created;
        if (earlier is not null)
        {
            using var replaced = await Put(connection, $"items/{Uri.EscapeDataString(earlier.ItemId)}/content", content, earlier.ETag, ct);
            if (replaced.Ok) return Saved(SaveOutcome.Replaced, replaced, content);
            outcome = replaced.Status switch
            {
                HttpStatusCode.PreconditionFailed => SaveOutcome.ChangedInInbox,
                // A note that was moved out of the folder of Tatl can answer 403. A real refusal then also refuses the new file.
                HttpStatusCode.NotFound or HttpStatusCode.Forbidden => SaveOutcome.GoneFromInbox,
                _ => throw Failed(replaced, "replace"),
            };
        }

        var path = $"special/approot:/{Uri.EscapeDataString(name)}:/content?@microsoft.graph.conflictBehavior=rename";
        using var created = await Put(connection, path, content, null, ct);
        return created.Ok ? Saved(outcome, created, content) : throw Failed(created, "create");
    }

    private SaveResult Saved(SaveOutcome outcome, Answer answer, byte[] content)
    {
        if (answer.Text("id") is not { } id || answer.Text("eTag") is not { } eTag || answer.Text("name") is not { } name)
        {
            throw Unreadable("write");
        }

        var hash = Convert.ToHexStringLower(SHA256.HashData(content));
        return new SaveResult(outcome, id, eTag, name, time.GetUtcNow(), hash);
    }

    private async Task<Answer> Put(OneDriveConnection connection, string path, byte[] content, string? eTag, CancellationToken ct)
    {
        var cached = accessTokens.Get(connection, time.GetUtcNow());
        var answer = await Send(Request(cached ?? await Refresh(connection, ct)), ct);
        if (answer.Status != HttpStatusCode.Unauthorized) return answer;

        answer.Dispose();
        accessTokens.Remove(connection);
        if (cached is not null)
        {
            answer = await Send(Request(await Refresh(connection, ct)), ct);
            if (answer.Status != HttpStatusCode.Unauthorized) return answer;
            answer.Dispose();
            accessTokens.Remove(connection);
        }

        throw await SignedOut(connection);

        HttpRequestMessage Request(string token)
        {
            var request = new HttpRequestMessage(HttpMethod.Put, Drive + path) { Content = new ByteArrayContent(content) };
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("text/plain");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            if (eTag is not null) request.Headers.TryAddWithoutValidation("If-Match", eTag);
            return request;
        }
    }

    private async Task<string> Refresh(OneDriveConnection connection, CancellationToken ct)
    {
        var stored = await connections.UnprotectToken(connection.Tenant, ct) ?? throw await SignedOut(connection);
        using var answer = await PostForm("token", [("grant_type", "refresh_token"), ("refresh_token", stored), ("scope", Scopes)], ct);
        if (!answer.Ok)
        {
            throw answer.Text("error") is "invalid_grant" or "interaction_required" or "consent_required"
                ? await SignedOut(connection)
                : Failed(answer, "refresh");
        }

        if (answer.Text("access_token") is not { } access) throw Unreadable("refresh");

        // The new refresh token is stored also when the caller has gone, because Microsoft gave it already.
        if (answer.Text("refresh_token") is { } next && !await connections.ReplaceToken(connection, next, CancellationToken.None))
        {
            throw new OneDriveException(OneDriveFailure.SignedOut);
        }

        accessTokens.Put(connection, access, time.GetUtcNow().AddSeconds(answer.Number("expires_in") ?? 0) - Margin);
        return access;
    }

    private async Task<OneDriveException> SignedOut(OneDriveConnection connection)
    {
        logger.LogWarning("Microsoft ended the OneDrive sign-in of {Tenant}.", connection.Tenant);
        accessTokens.Remove(connection);
        await connections.MarkTrouble(connection, LostSignIn, CancellationToken.None);
        return new OneDriveException(OneDriveFailure.SignedOut);
    }

    // The name is only for the page. The sign-in does not fail without it, because the device code works one time.
    private async Task<string> AccountName(string accessToken, CancellationToken ct)
    {
        var request = new HttpRequestMessage(HttpMethod.Get, Drive + "special/approot");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        try
        {
            using var answer = await Send(request, ct);
            if (answer.Ok && answer.Json is { } json
                && json.RootElement.TryGetProperty("createdBy", out var by) && by.ValueKind == JsonValueKind.Object
                && by.TryGetProperty("user", out var user) && user.ValueKind == JsonValueKind.Object
                && user.TryGetProperty("displayName", out var name) && name.ValueKind == JsonValueKind.String)
            {
                return name.GetString()!;
            }

            logger.LogWarning("Microsoft told no account name: {Status}.", (int)answer.Status);
        }
        catch (OneDriveException e)
        {
            logger.LogWarning("Microsoft told no account name: {Failure}.", e.Failure);
        }

        return "";
    }

    private static bool LacksPermission(Answer answer) =>
        answer.Text("scope") is { } scope && !scope.Contains(Permission, StringComparison.OrdinalIgnoreCase);

    private Task<Answer> PostForm(string endpoint, (string Key, string Value)[] fields, CancellationToken ct)
    {
        var form = fields.Prepend(("client_id", options.Value.ClientId)).Select(f => KeyValuePair.Create(f.Item1, f.Item2));
        return Send(new HttpRequestMessage(HttpMethod.Post, Login + endpoint) { Content = new FormUrlEncodedContent(form) }, ct);
    }

    private async Task<Answer> Send(HttpRequestMessage request, CancellationToken ct)
    {
        using (request)
        {
            try
            {
                using var response = await http.SendAsync(request, ct);
                var body = await response.Content.ReadAsByteArrayAsync(ct);
                JsonDocument? json = null;
                try
                {
                    json = JsonDocument.Parse(body);
                }
                catch (JsonException)
                {
                }

                var after = response.Headers.RetryAfter;
                return new Answer(response.StatusCode, json, after?.Delta ?? after?.Date - time.GetUtcNow());
            }
            catch (Exception e) when (e is HttpRequestException or IOException || e is OperationCanceledException && !ct.IsCancellationRequested)
            {
                logger.LogWarning("Microsoft is out of reach: {Error}.", e.GetType().Name);
                throw new OneDriveException(OneDriveFailure.OutOfReach);
            }
        }
    }

    private OneDriveException Failed(Answer answer, string step)
    {
        var failure = (int)answer.Status switch
        {
            507 => OneDriveFailure.Full,
            409 or 423 or 429 or 503 => OneDriveFailure.Busy,
            >= 400 and < 500 => OneDriveFailure.Refused,
            _ => OneDriveFailure.OutOfReach,
        };
        logger.LogWarning("Microsoft answered {Status} to the {Step}: {Failure}.", (int)answer.Status, step, failure);
        return new OneDriveException(failure, answer.RetryAfter);
    }

    private OneDriveException Unreadable(string step)
    {
        logger.LogWarning("Microsoft gave an answer to the {Step} that Tatl cannot read.", step);
        return new OneDriveException(OneDriveFailure.OutOfReach);
    }

    private sealed record Answer(HttpStatusCode Status, JsonDocument? Json, TimeSpan? RetryAfter) : IDisposable
    {
        public bool Ok => (int)Status is >= 200 and < 300;

        public string? Text(string name) => Property(name) is { ValueKind: JsonValueKind.String } p && p.GetString() is { Length: > 0 } s ? s : null;

        public int? Number(string name) => Property(name) is { ValueKind: JsonValueKind.Number } p && p.TryGetInt32(out var n) ? n : null;

        private JsonElement? Property(string name) =>
            Json is { RootElement.ValueKind: JsonValueKind.Object } json && json.RootElement.TryGetProperty(name, out var p) ? p : null;

        public void Dispose() => Json?.Dispose();
    }
}

public static class OneDriveClientExtensions
{
    public const string HttpClientKey = "OneDrive";

    /// <summary>Needs <see cref="IOneDriveConnectionStore"/>. No redirect is followed, so a request stays at Microsoft.</summary>
    public static IServiceCollection AddOneDriveClient(this IServiceCollection services, IConfiguration config)
    {
        services.Configure<OneDriveOptions>(config.GetSection(OneDriveOptions.Section));
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<OneDriveAccessTokens>();
        services.TryAddKeyedSingleton(HttpClientKey, (_, _) => new HttpClient(Handler()));
        services.AddScoped<IOneDrive>(s => ActivatorUtilities.CreateInstance<OneDriveClient>(s, s.GetRequiredKeyedService<HttpClient>(HttpClientKey)));
        return services;
    }

    public static SocketsHttpHandler Handler() => new() { AllowAutoRedirect = false, PooledConnectionLifetime = TimeSpan.FromMinutes(5) };
}
