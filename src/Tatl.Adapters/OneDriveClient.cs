using System.Collections.Concurrent;
using System.Diagnostics;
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
    private const int MaxNumber = 10;
    private static readonly TimeSpan Margin = TimeSpan.FromMinutes(1);
    internal static readonly HttpRequestOptionsKey<bool> Download = new("tatl.download");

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

    public async Task<SaveResult> Save(
        TenantId tenant, Guid recordingId, string name, byte[] content, InboxEntry? earlier, Func<InboxEntry, Task> keep, CancellationToken ct)
    {
        var connection = await connections.Get(tenant, ct) ?? throw new OneDriveException(OneDriveFailure.SignedOut);
        var hash = Hash(content);
        var entry = earlier;
        SaveOutcome? untold = null;
        if (entry?.Unconfirmed is { } sent && await Lost(connection, entry, sent, ct) is { } lost)
        {
            entry = lost.Entry(recordingId);
            await keep(entry);
            if (entry.ContentSha256 == hash) return lost;
            if (sent.Outcome is SaveOutcome.ChangedInInbox or SaveOutcome.GoneFromInbox) untold = sent.Outcome;
        }

        var outcome = SaveOutcome.Created;
        if (entry is { Confirmed: true })
        {
            var told = untold ?? SaveOutcome.Replaced;
            await keep(entry with { Unconfirmed = new InboxWrite(null, entry.Name, hash, told) });
            using var replaced = await Put(connection, $"{Item(entry.ItemId)}/content", content, entry.ETag, ct);
            if (replaced.Ok) return Saved(told, replaced, content);
            switch (replaced.Status)
            {
                case HttpStatusCode.PreconditionFailed:
                    // The version also changes without a change of the text.
                    if ((await Read(connection, Item(entry.ItemId), hash, told, ct)).Same is { } same) return same;
                    outcome = SaveOutcome.ChangedInInbox;
                    break;
                // A note that was moved out of the folder of Tatl can answer 403. A real refusal then also refuses the new file.
                case HttpStatusCode.NotFound or HttpStatusCode.Forbidden:
                    outcome = SaveOutcome.GoneFromInbox;
                    break;
                default:
                    throw Failed(replaced, "replace");
            }
        }

        var folder = await Target(connection, ct);
        entry ??= new InboxEntry(recordingId, "", "", name, time.GetUtcNow(), "");
        await keep(entry with { Unconfirmed = new InboxWrite(folder, name, hash, outcome) });
        var path = $"{folder}:/{Uri.EscapeDataString(name)}:/content?@microsoft.graph.conflictBehavior=rename";
        using var created = await Put(connection, path, content, null, ct);
        if (created.Ok) return Saved(outcome, created, content);
        if (created.Status == HttpStatusCode.NotFound) throw new OneDriveException(OneDriveFailure.Busy);
        throw Failed(created, "create");
    }

    /// <summary>The note of a write that Microsoft took without telling it. A note with another text is not that note.</summary>
    private async Task<SaveResult?> Lost(OneDriveConnection connection, InboxEntry entry, InboxWrite sent, CancellationToken ct)
    {
        if (sent.Folder is null) return (await Read(connection, Item(entry.ItemId), sent.ContentSha256, sent.Outcome, ct)).Same;

        // Microsoft gives a new note a number when another file has the name.
        var stem = Path.GetFileNameWithoutExtension(sent.Name);
        for (var number = 0; number <= MaxNumber; number++)
        {
            var name = number == 0 ? sent.Name : $"{stem} {number}{Path.GetExtension(sent.Name)}";
            var (there, same) = await Read(connection, $"{sent.Folder}:/{Uri.EscapeDataString(name)}", sent.ContentSha256, sent.Outcome, ct);
            if (same is not null) return same;
            if (!there && number > 0) break;
        }

        return null;
    }

    private async Task<(bool There, SaveResult? Same)> Read(
        OneDriveConnection connection, string path, string hash, SaveOutcome outcome, CancellationToken ct)
    {
        // The version is read before the text. A change in between then refuses the next write over it.
        using var item = await Graph(connection, HttpMethod.Get, path, null, null, null, ct);
        if (item.Status is HttpStatusCode.NotFound or HttpStatusCode.Forbidden) return (false, null);
        if (!item.Ok) throw Failed(item, "note");
        if (item.IsFolder) return (true, null);
        if (item.Text("id") is not { } id || item.Text("eTag") is not { } eTag || item.Text("name") is not { } name)
        {
            throw Unreadable("note");
        }

        var content = await Content(connection, id, ct);
        return content is not null && Hash(content) == hash
            ? (true, new SaveResult(outcome, id, eTag, name, time.GetUtcNow(), hash))
            : (true, null);
    }

    /// <summary>Microsoft answers with the address of the text. That address needs no token and gets none. Null: the note is gone.</summary>
    private async Task<byte[]?> Content(OneDriveConnection connection, string id, CancellationToken ct)
    {
        using var answer = await Graph(connection, HttpMethod.Get, $"{Item(id)}/content", null, null, null, ct);
        if (answer.Status == HttpStatusCode.NotFound) return null;
        if (answer.Ok) return answer.Body;
        if (answer.Status != HttpStatusCode.Found) throw Failed(answer, "note text");
        if (answer.Location is not { IsAbsoluteUri: true } address || address.Scheme != Uri.UriSchemeHttps) throw Unreadable("note text");

        var request = new HttpRequestMessage(HttpMethod.Get, address);
        request.Options.Set(Download, true);
        using var text = await Send(request, ct);
        if (text.Status == HttpStatusCode.NotFound) return null;
        return text.Ok ? text.Body : throw Failed(text, "note text");
    }

    public async Task<FolderPlace> EnsureFolder(TenantId tenant, string folder, CancellationToken ct)
    {
        var connection = await connections.Get(tenant, ct) ?? throw new OneDriveException(OneDriveFailure.SignedOut);
        return await Ensure(connection, Parts(folder), ct);
    }

    public async Task<FolderPlace?> FindFolder(TenantId tenant, CancellationToken ct)
    {
        var connection = await connections.Get(tenant, ct) ?? throw new OneDriveException(OneDriveFailure.SignedOut);
        var parts = Parts(connection.Folder);
        if (parts.Length > 0 && await Kept(connection, ct) is { } kept) return kept;
        using var found = await GetFolder(connection, parts, ct);
        if (found.Status == HttpStatusCode.NotFound) return null;
        if (!found.Ok) throw Failed(found, "folder");
        return parts.Length > 0 && !found.IsFolder ? null : Place(found);
    }

    private async Task<string> Target(OneDriveConnection connection, CancellationToken ct)
    {
        var parts = Parts(connection.Folder);
        if (parts.Length == 0) return "special/approot";
        if (await Kept(connection, ct) is { } kept) return Item(kept.ItemId!);

        var made = await Ensure(connection, parts, ct);
        await connections.SetFolderId(connection, made.ItemId!, ct);
        return Item(made.ItemId!);
    }

    private async Task<FolderPlace?> Kept(OneDriveConnection connection, CancellationToken ct)
    {
        if (connection.FolderId is not { } id) return null;

        using var found = await Graph(connection, HttpMethod.Get, Item(id), null, null, null, ct);
        if (found.Status is HttpStatusCode.NotFound or HttpStatusCode.Forbidden or HttpStatusCode.BadRequest) return null;
        if (!found.Ok) throw Failed(found, "folder");
        if (!found.IsFolder) throw Unreadable("folder");
        return Place(found) with { ItemId = id };
    }

    private static string Item(string id) => $"items/{Uri.EscapeDataString(id)}";

    private async Task<FolderPlace> Ensure(OneDriveConnection connection, string[] parts, CancellationToken ct)
    {
        var found = await GetFolder(connection, parts, ct);
        try
        {
            if (found.Status == HttpStatusCode.NotFound && parts.Length > 0)
            {
                var parentId = await AppFolderId(connection, ct);
                foreach (var name in parts) parentId = await Make(connection, parentId, name, ct);
                found.Dispose();
                found = await GetFolder(connection, parts, ct);
            }

            if (!found.Ok) throw Failed(found, "folder");
            if (parts.Length > 0 && !found.IsFolder) throw found.Text("name") is null ? Unreadable("folder") : NotAFolder();
            var place = Place(found);
            return parts.Length == 0 ? place : place with { ItemId = found.Text("id") ?? throw Unreadable("folder") };
        }
        finally
        {
            found.Dispose();
        }
    }

    private async Task<string> AppFolderId(OneDriveConnection connection, CancellationToken ct)
    {
        using var found = await GetFolder(connection, [], ct);
        if (!found.Ok) throw Failed(found, "folder");
        return found.Text("id") ?? throw Unreadable("folder");
    }

    /// <summary>Gives the id of the folder, new or already there. Microsoft refuses this request on the address of the app folder, so it goes to the id of the parent.</summary>
    private async Task<string> Make(OneDriveConnection connection, string parentId, string name, CancellationToken ct)
    {
        var body = JsonSerializer.SerializeToUtf8Bytes(new Dictionary<string, object>
        {
            ["name"] = name,
            ["folder"] = new { },
            ["@microsoft.graph.conflictBehavior"] = "fail",
        });
        using var made = await Graph(connection, HttpMethod.Post, $"{Item(parentId)}/children", body, "application/json", null, ct);
        if (made.Ok) return made.Text("id") ?? throw Unreadable("new folder");
        // The parent went away after Tatl got its id. The next try makes it again.
        if (made.Status == HttpStatusCode.NotFound) throw new OneDriveException(OneDriveFailure.Busy);
        if (made.Status != HttpStatusCode.Conflict) throw Failed(made, "new folder");

        using var there = await Graph(connection, HttpMethod.Get, $"{Item(parentId)}:/{Uri.EscapeDataString(name)}", null, null, null, ct);
        if (!there.Ok) throw Failed(made, "new folder");
        if (!there.IsFolder) throw NotAFolder();
        return there.Text("id") ?? throw Unreadable("folder");
    }

    private Task<Answer> GetFolder(OneDriveConnection connection, string[] parts, CancellationToken ct) =>
        Graph(connection, HttpMethod.Get, parts.Length == 0 ? "special/approot" : Folder(parts), null, null, null, ct);

    private static string Folder(string[] parts) => $"special/approot:/{string.Join('/', parts.Select(Uri.EscapeDataString))}";

    private static string[] Parts(string folder) => folder.Split('/', StringSplitOptions.RemoveEmptyEntries);

    private FolderPlace Place(Answer answer)
    {
        if (answer.Text("name") is not { } name) throw Unreadable("folder");

        const string top = "root:";
        var parent = answer.ParentPath ?? "";
        var at = parent.IndexOf(top, StringComparison.Ordinal);
        if (at < 0)
        {
            logger.LogWarning("Microsoft told no place of the folder.");
            return new FolderPlace(null);
        }

        var above = Uri.UnescapeDataString(parent[(at + top.Length)..]).Trim('/');
        return new FolderPlace(above.Length == 0 ? name : $"{above}/{name}");
    }

    private OneDriveException NotAFolder()
    {
        logger.LogWarning("A file has the name of the folder in OneDrive.");
        return new OneDriveException(OneDriveFailure.NotAFolder);
    }

    private SaveResult Saved(SaveOutcome outcome, Answer answer, byte[] content)
    {
        if (answer.Text("id") is not { } id || answer.Text("eTag") is not { } eTag || answer.Text("name") is not { } name)
        {
            throw Unreadable("write");
        }

        return new SaveResult(outcome, id, eTag, name, time.GetUtcNow(), Hash(content));
    }

    private static string Hash(byte[] content) => Convert.ToHexStringLower(SHA256.HashData(content));

    private Task<Answer> Put(OneDriveConnection connection, string path, byte[] content, string? eTag, CancellationToken ct) =>
        Graph(connection, HttpMethod.Put, path, content, "text/plain", eTag, ct);

    private async Task<Answer> Graph(OneDriveConnection connection, HttpMethod method, string path, byte[]? content, string? contentType, string? eTag, CancellationToken ct)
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
            var request = new HttpRequestMessage(method, Drive + path);
            if (content is not null)
            {
                request.Content = new ByteArrayContent(content);
                request.Content.Headers.ContentType = new MediaTypeHeaderValue(contentType!);
            }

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
                return new Answer(response.StatusCode, json, after?.Delta ?? after?.Date - time.GetUtcNow(), body, response.Headers.Location);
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
        logger.LogWarning("Microsoft answered {Status} {Code} to the {Step}: {Failure}.", (int)answer.Status, answer.ErrorCode, step, failure);
        return new OneDriveException(failure, answer.RetryAfter);
    }

    private OneDriveException Unreadable(string step)
    {
        logger.LogWarning("Microsoft gave an answer to the {Step} that Tatl cannot read.", step);
        return new OneDriveException(OneDriveFailure.OutOfReach);
    }

    private sealed record Answer(HttpStatusCode Status, JsonDocument? Json, TimeSpan? RetryAfter, byte[] Body, Uri? Location) : IDisposable
    {
        public bool Ok => (int)Status is >= 200 and < 300;

        public string? Text(string name) => Property(name) is { ValueKind: JsonValueKind.String } p && p.GetString() is { Length: > 0 } s ? s : null;

        public int? Number(string name) => Property(name) is { ValueKind: JsonValueKind.Number } p && p.TryGetInt32(out var n) ? n : null;

        private JsonElement? Property(string name) =>
            Json is { RootElement.ValueKind: JsonValueKind.Object } json && json.RootElement.TryGetProperty(name, out var p) ? p : null;

        /// <summary>Only a code of letters and digits goes into the log, so that no name and no path does.</summary>
        public string ErrorCode =>
            Property("error") is { ValueKind: JsonValueKind.Object } error
            && error.TryGetProperty("code", out var code) && code.ValueKind == JsonValueKind.String
            && code.GetString() is { Length: > 0 and <= 64 } text && text.All(char.IsAsciiLetterOrDigit)
                ? text
                : "-";

        public bool IsFolder => Property("folder") is { ValueKind: JsonValueKind.Object };

        public string? ParentPath =>
            Property("parentReference") is { ValueKind: JsonValueKind.Object } parent
            && parent.TryGetProperty("path", out var path) && path.ValueKind == JsonValueKind.String
                ? path.GetString()
                : null;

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

    public static SocketsHttpHandler Handler() => new()
    {
        AllowAutoRedirect = false,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        ActivityHeadersPropagator = new NoNoteInSpans(DistributedContextPropagator.Current),
    };

    /// <summary>A Graph address holds the name of the note and of the folder, and the address of a text gives access to it. They never go into a span. The handler calls this after it set the tags of the span.</summary>
    private sealed class NoNoteInSpans(DistributedContextPropagator inner) : DistributedContextPropagator
    {
        private const string Drive = "/me/drive";

        public override IReadOnlyCollection<string> Fields => inner.Fields;

        public override void Inject(Activity? activity, object? carrier, PropagatorSetterCallback? setter)
        {
            if (activity?.GetTagItem("url.full") is string full && full.IndexOf(Drive + "/", StringComparison.Ordinal) is >= 0 and var at)
                activity.SetTag("url.full", full[..(at + Drive.Length)]);
            if (carrier is HttpRequestMessage { RequestUri: { } address } request && request.Options.TryGetValue(OneDriveClient.Download, out _))
                activity?.SetTag("url.full", address.GetLeftPart(UriPartial.Authority));
            inner.Inject(activity, carrier, setter);
        }

        public override void ExtractTraceIdAndState(object? carrier, PropagatorGetterCallback? getter, out string? traceId, out string? traceState) =>
            inner.ExtractTraceIdAndState(carrier, getter, out traceId, out traceState);

        public override IEnumerable<KeyValuePair<string, string?>>? ExtractBaggage(object? carrier, PropagatorGetterCallback? getter) =>
            inner.ExtractBaggage(carrier, getter);
    }
}
