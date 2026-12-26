using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Tatl.Adapters;
using Tatl.Core;
using Tatl.Pipeline;

namespace Tatl.Host;

/// <summary>The OneDrive connection of a person and the save of one recording to it. The tenant comes from the login, never from the request.</summary>
public static class TatlOneDrive
{
    private const string Waiting = "waiting";
    private const string Done = "done";
    private const string Refused = "refused";
    private const string TooLate = "too-late";
    private static readonly TimeSpan SlowDownStep = TimeSpan.FromSeconds(5);
    private static readonly TimeSpan PlaceWait = TimeSpan.FromSeconds(10);

    public static void AddTatlOneDrive(this WebApplicationBuilder b)
    {
        b.Services.AddOneDriveClient(b.Configuration);
        b.Services.AddSingleton<SignIns>();
        b.Services.AddSingleton<SaveGates>();
    }

    public static void MapTatlOneDrive(this WebApplication app)
    {
        var settings = app.MapGroup("/api/settings/onedrive").RequireAuthorization(TatlAuth.AllowedPolicy);

        settings.MapGet("", async (HttpContext context) =>
        {
            NoStore(context);
            var available = Available(context.RequestServices);
            var connection = available
                ? await context.RequestServices.GetRequiredService<IOneDriveConnectionStore>().Get(Tenant(context), context.RequestAborted)
                : null;
            string? place = null;
            if (connection is { Trouble: null } working) (connection, place) = await PresentPlace(context, working);
            return Results.Json(new
            {
                available,
                connected = connection is not null,
                account = connection?.Account,
                date = connection?.SavedAt,
                trouble = connection?.Trouble,
                folder = connection?.Folder,
                place,
            });
        });

        var connected = settings.MapGroup("").AddEndpointFilter(async (call, next) =>
            Available(call.HttpContext.RequestServices) ? await next(call) : Results.NotFound());

        connected.MapDelete("", async (HttpContext context, [FromServices] SignIns signIns) =>
        {
            var tenant = Tenant(context);
            using (await signIns.Lock(tenant, context.RequestAborted))
            {
                signIns.Attempts.TryRemove(tenant, out _);
                await context.RequestServices.GetRequiredService<IOneDriveConnectionStore>().Delete(tenant, context.RequestAborted);
            }

            return Results.NoContent();
        });

        connected.MapPut("/folder", SetFolder);
        connected.MapPost("/connect", StartSignIn);
        connected.MapGet("/connect", PollSignIn);
        connected.MapDelete("/connect", CancelSignIn);

        app.MapPost("/api/recordings/{id:guid}/inbox", Save).RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    /// <summary>The <c>inbox</c> of the view of a recording: null when it was never saved.</summary>
    internal static async Task<object?> InboxView(HttpContext context, Recording recording, string? type)
    {
        var ct = context.RequestAborted;
        var entries = context.RequestServices.GetRequiredService<IInboxEntries>();
        if (await entries.Get(recording.Tenant, recording.Id, ct) is not { Confirmed: true } entry) return null;

        var changed = PublicAddress(context) is not { } address
            || await Note(context, recording, type, address, ct) is not { } note
            || Convert.ToHexStringLower(SHA256.HashData(note)) != entry.ContentSha256;
        return new { name = entry.Name, date = entry.SavedAt, changed };
    }

    /// <summary>A client id is set and there is a database for the connection.</summary>
    internal static bool Available(IServiceProvider services) =>
        services.GetRequiredService<IOptions<OneDriveOptions>>().Value.ClientId is { Length: > 0 }
        && services.GetService<IOneDriveConnectionStore>() is not null
        && services.GetService<IInboxEntries>() is not null;

    private static async Task<(OneDriveConnection? Connection, string? Place)> PresentPlace(HttpContext context, OneDriveConnection connection)
    {
        using var wait = new CancellationTokenSource(PlaceWait, context.RequestServices.GetRequiredService<TimeProvider>());
        using var either = CancellationTokenSource.CreateLinkedTokenSource(wait.Token, context.RequestAborted);
        try
        {
            var found = await context.RequestServices.GetRequiredService<IOneDrive>().FindFolder(connection.Tenant, either.Token);
            return (connection, found?.Path);
        }
        catch (OneDriveException e)
        {
            var now = e.Failure == OneDriveFailure.SignedOut
                ? await context.RequestServices.GetRequiredService<IOneDriveConnectionStore>().Get(connection.Tenant, context.RequestAborted)
                : connection;
            return (now, null);
        }
        catch (OperationCanceledException) when (!context.RequestAborted.IsCancellationRequested)
        {
            return (connection, null);
        }
    }

    private static async Task<IResult> SetFolder(FolderChoice choice, HttpContext context)
    {
        NoStore(context);
        var ct = context.RequestAborted;
        var tenant = Tenant(context);
        if (choice.Folder is null) return Invalid("no-folder");
        if (!InboxFolder.TryParse(choice.Folder, out var folder, out var reason)) return Invalid(reason!);

        var connections = context.RequestServices.GetRequiredService<IOneDriveConnectionStore>();
        if (await connections.Get(tenant, ct) is not { } connection) return Conflict("not-connected");
        if (connection.Trouble is not null) return Conflict(Reason(OneDriveFailure.SignedOut));

        try
        {
            var place = await context.RequestServices.GetRequiredService<IOneDrive>().EnsureFolder(tenant, folder, ct);
            return await connections.SetFolder(connection, folder, place.ItemId, ct)
                ? Results.Json(new { folder, place = place.Path })
                : Conflict("not-connected");
        }
        catch (OneDriveException e)
        {
            return Failed(context, e);
        }

        static IResult Invalid(string reason) => Results.Json(new { reason }, statusCode: StatusCodes.Status400BadRequest);
    }

    private static async Task<IResult> StartSignIn(HttpContext context, [FromServices] SignIns signIns, TimeProvider time)
    {
        NoStore(context);
        var ct = context.RequestAborted;
        var tenant = Tenant(context);
        using (await signIns.Lock(tenant, ct))
        {
            // A second press, or a second page, gets the code that is still open.
            if (signIns.Attempts.TryGetValue(tenant, out var open) && open.State == Waiting && open.Code.ExpiresAt > time.GetUtcNow())
                return View(open);

            try
            {
                var code = await context.RequestServices.GetRequiredService<IOneDrive>().StartSignIn(ct);
                var attempt = new Attempt(code, Waiting, code.Pause, time.GetUtcNow() + code.Pause, null);
                signIns.Attempts[tenant] = attempt;
                return View(attempt);
            }
            catch (OneDriveException e)
            {
                return Failed(context, e);
            }
        }
    }

    private static async Task<IResult> PollSignIn(HttpContext context, [FromServices] SignIns signIns, TimeProvider time)
    {
        NoStore(context);
        var tenant = Tenant(context);
        using (await signIns.Lock(tenant, context.RequestAborted))
        {
            var connections = context.RequestServices.GetRequiredService<IOneDriveConnectionStore>();
            if (!signIns.Attempts.TryGetValue(tenant, out var attempt))
            {
                // The host restarted, or nobody started: a stored connection is the only thing that is left.
                return Ended(await connections.Get(tenant, context.RequestAborted) is { Trouble: null } ? Done : TooLate);
            }

            if (attempt.State != Waiting) return Ended(attempt.State);

            var now = time.GetUtcNow();
            if (attempt.Code.ExpiresAt <= now) return Ended((signIns.Attempts[tenant] = attempt with { State = TooLate }).State);
            if (now < attempt.NextPoll) return View(attempt);

            // Not the token of the request: the code works one time, so an answer of Microsoft must not get lost.
            try
            {
                var result = await context.RequestServices.GetRequiredService<IOneDrive>().PollSignIn(attempt.Code.Code, CancellationToken.None);
                if (result.State == SignInState.Done)
                    await connections.Save(tenant, result.Account!, result.RefreshToken!, CancellationToken.None);
                var pause = result.State == SignInState.SlowDown ? attempt.Pause + SlowDownStep : attempt.Pause;
                var state = result.State switch
                {
                    SignInState.Done => Done,
                    SignInState.Refused => Refused,
                    SignInState.TooLate => TooLate,
                    _ => Waiting,
                };
                attempt = attempt with { State = state, Pause = pause, NextPoll = now + pause, Trouble = null };
            }
            catch (OneDriveException e) when (e.Failure == OneDriveFailure.Refused)
            {
                attempt = attempt with { State = Refused };
            }
            catch (OneDriveException e)
            {
                var pause = e.RetryAfter > attempt.Pause ? e.RetryAfter.Value : attempt.Pause;
                attempt = attempt with { NextPoll = now + pause, Trouble = Reason(e.Failure) };
            }

            signIns.Attempts[tenant] = attempt;
            return attempt.State == Waiting ? View(attempt) : Ended(attempt.State);
        }
    }

    /// <summary>Forgets the open code only: a connection that needs a new sign-in stays.</summary>
    private static async Task<IResult> CancelSignIn(HttpContext context, [FromServices] SignIns signIns)
    {
        var tenant = Tenant(context);
        using (await signIns.Lock(tenant, context.RequestAborted))
        {
            signIns.Attempts.TryRemove(tenant, out _);
        }

        return Results.NoContent();
    }

    private static async Task<IResult> Save(Guid id, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] SaveGates gates)
    {
        var services = context.RequestServices;
        if (!Available(services)) return Results.NotFound();

        var ct = context.RequestAborted;
        var tenant = Tenant(context);
        if (await repository.Get(tenant, id, ct) is null) return Results.NotFound();

        using (await gates.Lock((tenant, id), ct))
        {
            if (await repository.Get(tenant, id, ct) is not { } recording) return Results.NotFound();
            if (recording.State != RecordingState.Done) return Conflict("not-done");
            if (await services.GetRequiredService<IOneDriveConnectionStore>().Get(tenant, ct) is not { } connection) return Conflict("not-connected");
            if (connection.Trouble is not null) return Conflict(Reason(OneDriveFailure.SignedOut));
            if (PublicAddress(context) is not { } address) return Conflict("no-address");

            var types = services.GetService<IOutputTypeRepository>();
            var type = recording.TypeId is { } typeId && types is not null ? (await types.Get(tenant, typeId, ct))?.Name : null;
            if (await Note(context, recording, type, address, ct) is not { } note) return Conflict("no-text");

            var entries = services.GetRequiredService<IInboxEntries>();
            var earlier = await entries.Get(tenant, id, ct);
            // Not the token of the request: a note that is written must also be remembered.
            try
            {
                var saved = await services.GetRequiredService<IOneDrive>()
                    .Save(tenant, id, InboxNote.Name(recording, type), note, earlier, Keep, CancellationToken.None);
                await Keep(saved.Entry(id));
                return Results.Json(new
                {
                    name = saved.Name,
                    date = saved.SavedAt,
                    earlier = saved.Outcome switch
                    {
                        SaveOutcome.ChangedInInbox => "changed",
                        SaveOutcome.GoneFromInbox => "gone",
                        _ => null,
                    },
                });
            }
            catch (OneDriveException e)
            {
                return Failed(context, e);
            }
            catch (RecordingGoneException)
            {
                return Results.NotFound();
            }

            async Task Keep(InboxEntry entry)
            {
                if (!await entries.Put(tenant, entry, CancellationToken.None)) throw new RecordingGoneException();
            }
        }
    }

    private static async Task<byte[]?> Note(HttpContext context, Recording recording, string? type, Uri publicAddress, CancellationToken ct)
    {
        var artifacts = context.RequestServices.GetRequiredService<IArtifactStore>();
        if (await CurrentOutput.Read(artifacts, recording.Tenant, recording.Id, ct) is not { } shown) return null;

        var source = new Uri(publicAddress, $"recording.html?id={recording.Id}");
        return InboxNote.Build(recording, type, Encoding.UTF8.GetString(shown.Utf8), source);
    }

    /// <summary>The first host of AllowedHosts, which is the public host name of this Tatl. Never a header of the request.</summary>
    private static Uri? PublicAddress(HttpContext context) =>
        context.RequestServices.GetRequiredService<IConfiguration>()["AllowedHosts"]?
            .Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Where(h => !h.Contains('*'))
            .Select(h => Uri.TryCreate($"https://{new HostString(h).ToUriComponent()}/", UriKind.Absolute, out var address) ? address : null)
            .FirstOrDefault(a => a is not null);

    private static IResult View(Attempt a) => Results.Json(new
    {
        state = a.State,
        code = a.Code.UserCode,
        address = a.Code.Address,
        expiresAt = a.Code.ExpiresAt,
        pause = (int)Math.Ceiling(a.Pause.TotalSeconds),
        trouble = a.Trouble,
    });

    private static IResult Ended(string state) => Results.Json(new { state });

    private static IResult Conflict(string reason) => Results.Json(new { reason }, statusCode: StatusCodes.Status409Conflict);

    private static IResult Failed(HttpContext context, OneDriveException e)
    {
        if (e.RetryAfter is { } after && after > TimeSpan.Zero)
            context.Response.Headers.RetryAfter = ((int)Math.Ceiling(after.TotalSeconds)).ToString(System.Globalization.CultureInfo.InvariantCulture);
        return Results.Json(new { reason = Reason(e.Failure) }, statusCode: e.Failure switch
        {
            OneDriveFailure.SignedOut or OneDriveFailure.NotAFolder => StatusCodes.Status409Conflict,
            OneDriveFailure.Full => StatusCodes.Status507InsufficientStorage,
            OneDriveFailure.Busy => StatusCodes.Status503ServiceUnavailable,
            _ => StatusCodes.Status502BadGateway,
        });
    }

    private static string Reason(OneDriveFailure failure) => failure switch
    {
        OneDriveFailure.SignedOut => "signed-out",
        OneDriveFailure.Refused => "refused",
        OneDriveFailure.Full => "full",
        OneDriveFailure.Busy => "busy",
        OneDriveFailure.NotAFolder => "not-a-folder",
        _ => "out-of-reach",
    };

    private static void NoStore(HttpContext context) => context.Response.Headers.CacheControl = "no-store";

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());

    private sealed record FolderChoice(string? Folder);

    private sealed class RecordingGoneException : Exception;

    private sealed record Attempt(DeviceCode Code, string State, TimeSpan Pause, DateTimeOffset NextPoll, string? Trouble);

    /// <summary>One caller at a time for each key. The host is one process.</summary>
    private class Gates<TKey> where TKey : notnull
    {
        private readonly ConcurrentDictionary<TKey, SemaphoreSlim> gates = new();

        public async Task<IDisposable> Lock(TKey key, CancellationToken ct)
        {
            var gate = gates.GetOrAdd(key, _ => new SemaphoreSlim(1, 1));
            await gate.WaitAsync(ct);
            return new Release(gate);
        }

        private sealed class Release(SemaphoreSlim gate) : IDisposable
        {
            public void Dispose() => gate.Release();
        }
    }

    /// <summary>The sign-ins that run, in memory only. The device code never leaves the server.</summary>
    private sealed class SignIns : Gates<TenantId>
    {
        public ConcurrentDictionary<TenantId, Attempt> Attempts { get; } = new();
    }

    private sealed class SaveGates : Gates<(TenantId, Guid)>;
}
