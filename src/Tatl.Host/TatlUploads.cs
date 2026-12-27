using System.Data.Common;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using tusdotnet;
using tusdotnet.Models;
using tusdotnet.Models.Configuration;
using tusdotnet.Models.Expiration;
using tusdotnet.Interfaces;
using tusdotnet.Stores;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Host;

/// <summary>Resumable upload (tus) at /api/uploads. A finished upload becomes a Recording in state Uploaded.</summary>
public static class TatlUploads
{
    public const string RecordingHeader = "X-Tatl-Recording";
    public const long MaxUploadBytes = 1L << 30;
    public const string DefaultLocales = "nl-NL,en-US";
    private const int MaxTitleLength = 200;

    // Reading the options value throws OptionsValidationException when Storage:DataRoot is missing or relative.
    internal static string TusDir(IServiceProvider sp) =>
        Directory.CreateDirectory(Path.Combine(sp.GetRequiredService<IOptions<TatlStorageOptions>>().Value.DataRoot, ".tus")).FullName;

    public static void MapTatlUploads(this WebApplication app)
    {
        var store = app.Services.GetRequiredService<TusDiskStore>();
        var dir = app.Services.GetRequiredService<UploadSweeper>().Directory;
        var expiration = app.Configuration.GetValue("Uploads:Expiration", TimeSpan.FromHours(24));

        app.MapTus("/api/uploads", _ => Task.FromResult(new DefaultTusConfiguration
        {
            Store = store,
            MaxAllowedUploadSizeInBytesLong = MaxUploadBytes,
            Expiration = new AbsoluteExpiration(expiration),
            // Concatenation would let a final upload join the partial uploads of another tenant.
            AllowedExtensions = TusExtensions.All.Except(TusExtensions.Concatenation),
            Events = new Events
            {
                OnBeforeCreateAsync = async ctx =>
                {
                    if (ctx.UploadLength == 0) { ctx.FailRequest("An empty upload is not allowed."); return; }
                    string? Meta(string key) => ctx.Metadata.TryGetValue(key, out var value) ? value.GetString(Encoding.UTF8) : null;
                    if (Meta(RecordingMeta) is null) return;
                    if (!TryPart(Meta, out var recordingId, out var number)) { ctx.FailRequest("recordingId must be a guid and part a number from 2."); return; }
                    var repository = ctx.HttpContext.RequestServices.GetRequiredService<IRecordingRepository>();
                    if (await repository.Get(Tenant(ctx.HttpContext), recordingId, ctx.HttpContext.RequestAborted) is not { } recording) ctx.FailRequest(HttpStatusCode.NotFound, "");
                    else if (recording.State is not (RecordingState.Uploaded or RecordingState.AwaitingDetails)) ctx.FailRequest(HttpStatusCode.Conflict, "Parts can only be added before conversion starts.");
                    else if ((await repository.Parts(recording.Tenant, recordingId, ctx.HttpContext.RequestAborted)).Any(p => p.Number == number)) ctx.FailRequest(HttpStatusCode.Conflict, "This part exists.");
                },
                // The creator owns the upload. Anyone else gets 404, as if it did not exist.
                OnCreateCompleteAsync = async ctx =>
                {
                    await File.WriteAllTextAsync(OwnerPath(dir, ctx.FileId), Tenant(ctx.HttpContext).ToString(), ctx.CancellationToken);
                    string? Meta(string key) => ctx.Metadata.TryGetValue(key, out var value) ? value.GetString(Encoding.UTF8) : null;
                    // The part is registered unfinished now, so no queueing call can pass while it uploads.
                    if (TryPart(Meta, out var recordingId, out var number))
                        await ctx.HttpContext.RequestServices.GetRequiredService<IRecordingRepository>().AddPart(Tenant(ctx.HttpContext), recordingId, number,
                            PartFileName(Meta("filename")), Meta("filetype") is { Length: > 0 } type ? type : "application/octet-stream", ctx.UploadLength, ctx.CancellationToken);
                },
                OnAuthorizeAsync = async ctx =>
                {
                    if (ctx.FileId is null) return;
                    var owner = await ReadOwner(dir, ctx.FileId, ctx.CancellationToken);
                    if (owner is null || owner != Tenant(ctx.HttpContext)) ctx.FailRequest(HttpStatusCode.NotFound);
                },
                OnFileCompleteAsync = ctx => Complete(ctx, store, dir),
            },
        })).RequireAuthorization(TatlAuth.AllowedPolicy);

        // A client that lost the final PATCH answer asks here, so it does not upload the same file again.
        app.MapGet("/api/upload-result/{fileId}", async (string fileId, HttpContext context, [FromServices] IRecordingRepository repository) =>
            await repository.Get(Tenant(context), RecordingId(fileId), context.RequestAborted) is { } recording ? Results.Ok(new { id = recording.Id }) : Results.NotFound())
            .RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    private const string RecordingMeta = "recordingId";

    /// <summary>The upload metadata <c>recordingId</c> and <c>part</c> (from 2: part 1 is the recording's own upload) name an extra part.</summary>
    internal static bool TryPart(Func<string, string?> meta, out Guid recordingId, out int number)
    {
        recordingId = default;
        number = 0;
        return Guid.TryParse(meta(RecordingMeta), out recordingId) && int.TryParse(meta("part"), NumberStyles.None, CultureInfo.InvariantCulture, out number) && number >= 2;
    }

    private static string PartFileName(string? name) => Path.GetFileName(name ?? "") is { Length: > 0 } n ? n : "recording";

    private static Guid RecordingId(string fileId) => new(MD5.HashData(Encoding.UTF8.GetBytes(fileId)));

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());

    internal static string OwnerPath(string dir, string fileId) => Path.Combine(dir, fileId + ".owner");

    // The id comes from the URL. Only a plain id may reach the file system.
    internal static async Task<TenantId?> ReadOwner(string dir, string fileId, CancellationToken ct) =>
        fileId.All(c => char.IsAsciiLetterOrDigit(c) || c == '-') && await UploadFileRules.ReadIfThere(OwnerPath(dir, fileId), ct) is { } owner ? TenantId.Parse(owner) : null;

    /// <summary>Removes the uploads of the tenant that are not a recording yet.</summary>
    internal static async Task DeleteUploads(TenantId tenant, IUploadFiles files, TusDiskStore store, string dir, CancellationToken ct)
    {
        foreach (var owner in files.List(dir, "*.owner"))
        {
            // Compared as text: a damaged owner file of someone else must not stop this.
            if (await UploadFileRules.ReadIfThere(owner, ct) != tenant.ToString()) continue;
            await store.DeleteFileAsync(Path.GetFileNameWithoutExtension(owner), ct);
            File.Delete(owner);
        }
    }

    // The request token is not used: a client disconnect must not leave a complete upload without a recording.
    private static async Task Complete(FileCompleteContext ctx, TusDiskStore store, string dir)
    {
        var id = await Finalize(ctx.FileId, ctx.HttpContext.RequestServices, store, dir, CancellationToken.None);
        if (id is { } recordingId) ctx.HttpContext.Response.Headers[RecordingHeader] = recordingId.ToString();
    }

    /// <summary>Stores the file as its registered part. Queues the recording once every part is stored. Returns the recording id, or null when the part was never registered.</summary>
    private static async Task<Guid?> FinalizePart(string fileId, TenantId tenant, ITusFile file, Func<string, string?> meta, IServiceProvider services, TusDiskStore store, string dir, CancellationToken ct)
    {
        var repository = services.GetRequiredService<IRecordingRepository>();
        Guid? result = null;
        if (TryPart(meta, out var id, out var number) && await repository.Get(tenant, id, ct) is { } recording
            && (await repository.Parts(tenant, id, ct)).FirstOrDefault(p => p.Number == number) is { } part)
        {
            if (!part.Uploaded)
            {
                await using (var content = await file.GetContentAsync(ct))
                    await services.GetRequiredService<IArtifactStore>().Write(tenant, id, ArtifactNames.Part(number, part.FileName), content, ct);
                await repository.CompletePart(tenant, id, number, ct);
            }

            // Both calls do nothing while another part is unfinished.
            if (recording.State == RecordingState.Uploaded) await services.GetRequiredService<IRecordingEvents>().UploadCompleted(recording, ct);
            else if (recording.State == RecordingState.AwaitingDetails && recording.DetailsConfirmed) await repository.TryMarkQueuedForRetry(tenant, id, ct);
            result = id;
        }

        await store.DeleteFileAsync(fileId, ct);
        File.Delete(OwnerPath(dir, fileId));
        return result;
    }

    // The only type of the tenant (seeding "Meeting" first, as GET /api/types does), or null for none or for several.
    private static async Task<Guid?> OnlyType(IServiceProvider services, TenantId tenant, CancellationToken ct)
    {
        if (services.GetService<IOutputTypeRepository>() is not { } types) return null;
        var all = await types.List(tenant, ct);
        if (all.Count == 0) all = [await types.EnsureSeeded(tenant, TatlTypes.Seed.Name, TatlTypes.Seed.Instructions, ct, TatlTypes.Seed.StatusLine)];
        return all is [var only] ? only.Id : null;
    }

    /// <summary>The recording id is derived from the upload id, so a repeat run finds the first result. Returns null when the upload is gone.</summary>
    internal static async Task<Guid?> Finalize(string fileId, IServiceProvider services, TusDiskStore store, string dir, CancellationToken ct)
    {
        if (await ReadOwner(dir, fileId, ct) is not { } tenant || await store.GetFileAsync(fileId, ct) is not { } file) return null;
        var metadata = await file.GetMetadataAsync(ct);
        string? Meta(string key) => metadata.TryGetValue(key, out var value) ? value.GetString(Encoding.UTF8) : null;
        if (Meta(RecordingMeta) is not null) return await FinalizePart(fileId, tenant, file, Meta, services, store, dir, ct);

        var fileName = Path.GetFileName(Meta("filename") ?? "") is { Length: > 0 } n ? n : "recording";
        var now = DateTimeOffset.UtcNow;
        var parsed = RecordingFileName.Parse(fileName, now,
            TimeZoneInfo.FindSystemTimeZoneById(services.GetRequiredService<IConfiguration>()["Recordings:TimeZone"] ?? "Europe/Amsterdam"));
        // A browser sends milliseconds; a value outside the range of DateTimeOffset is ignored.
        var recordedAt = parsed.RecordedAt
            ?? (long.TryParse(Meta("lastModified"), NumberStyles.None, CultureInfo.InvariantCulture, out var ms) && ms is > 0 and < 253402300799000
                ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : now);
        var title = parsed.Title.Trim() is { Length: > 0 } t ? t[..Math.Min(t.Length, MaxTitleLength)] : "recording";

        var id = RecordingId(fileId);
        var repository = services.GetRequiredService<IRecordingRepository>();
        var recording = await repository.Get(tenant, id, ct);
        if (recording is null)
        {
            await using (var content = await file.GetContentAsync(ct))
            {
                await services.GetRequiredService<IArtifactStore>().Write(tenant, id, ArtifactNames.Original(fileName), content, ct);
            }

            recording = new Recording(id, tenant, fileName, Meta("filetype") is { Length: > 0 } type ? type : "application/octet-stream",
                await store.GetUploadLengthAsync(fileId, ct) ?? 0, now, recordedAt, title, [], [], DefaultLocales,
                // A join lead waits for its parts: only Save (confirm) queues it, after the client has uploaded every part.
                Meta("join") is null ? RecordingState.Uploaded : RecordingState.AwaitingDetails, null, DetailsConfirmed: false);
            await repository.Add(recording with { TypeId = await OnlyType(services, tenant, ct) }, ct);
            UsageMetrics.Count(UsageMetrics.RecordingsCreated, "source", Meta("source") == "share" ? "share" : "file");
        }

        if (recording.State == RecordingState.Uploaded) await services.GetRequiredService<IRecordingEvents>().UploadCompleted(recording, ct);
        await store.DeleteFileAsync(fileId, ct);
        File.Delete(OwnerPath(dir, fileId));
        return id;
    }
}

/// <summary>Finishes complete uploads that have no recording yet, then removes expired incomplete uploads and their owner files.</summary>
public class UploadSweeper(TusDiskStore store, string directory, IServiceProvider services)
{
    public static readonly TimeSpan StaleAfter = TimeSpan.FromMinutes(10);
    public string Directory { get; } = directory;

    public virtual async Task Sweep(CancellationToken ct)
    {
        await Recover(ct);
        // The owner did not save the details in time: go on with the stored locales.
        using (var scope = services.CreateScope())
            UsageMetrics.DetailsAutoConfirmed.Add(await scope.ServiceProvider.GetRequiredService<IRecordingRepository>().ConfirmStale(DateTimeOffset.UtcNow - StaleAfter, ct));
        foreach (var id in await store.GetExpiredFilesAsync(ct)) File.Delete(TatlUploads.OwnerPath(Directory, id));
        await store.RemoveExpiredFilesAsync(ct);
    }

    private async Task Recover(CancellationToken ct)
    {
        var files = services.GetRequiredService<IUploadFiles>();
        foreach (var owner in files.List(Directory, "*.owner"))
        {
            var fileId = Path.GetFileNameWithoutExtension(owner);
            if (await files.ProgressIfThere(store, fileId, ct) is not { } upload || upload.Offset != upload.Length) continue;
            using var scope = services.CreateScope();
            try { await TatlUploads.Finalize(fileId, scope.ServiceProvider, store, Directory, CancellationToken.None); }
            catch (Exception e) when (e is IOException or InvalidOperationException or DbException) { scope.ServiceProvider.GetService<ILogger<UploadSweeper>>()?.LogError(e, "Could not finish upload {FileId}.", fileId); }
        }
    }
}

public sealed class UploadSweepService(UploadSweeper sweeper, IConfiguration configuration, ILogger<UploadSweepService> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await SweepOnce(stoppingToken);
        using var timer = new PeriodicTimer(configuration.GetValue("Uploads:SweepInterval", TimeSpan.FromMinutes(1)));
        while (await timer.WaitForNextTickAsync(stoppingToken)) await SweepOnce(stoppingToken);
    }

    // One I/O error must not stop the host.
    private async Task SweepOnce(CancellationToken ct)
    {
        try { await sweeper.Sweep(ct); }
        catch (Exception e) when (!ct.IsCancellationRequested) { logger.LogError(e, "Upload sweep failed."); }
    }
}
