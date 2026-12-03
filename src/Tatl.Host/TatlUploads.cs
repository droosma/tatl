using System.Data.Common;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using tusdotnet;
using tusdotnet.Models;
using tusdotnet.Models.Configuration;
using tusdotnet.Models.Expiration;
using tusdotnet.Stores;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Host;

/// <summary>Resumable upload (tus) at /api/uploads. A finished upload becomes a Recording in state Uploaded.</summary>
public static class TatlUploads
{
    public const string RecordingHeader = "X-Tatl-Recording";
    public const long MaxUploadBytes = 1L << 30;
    public const string DefaultLocales = "nl-NL,en-US";
    private const int MaxTitleLength = 200;

    public static void AddTatlRecordings(this WebApplicationBuilder builder)
    {
        TatlStorageOptions.AddTatlStorage(builder.Services, builder.Configuration);
        builder.Services.AddSingleton<IRecordingEvents, NoopRecordingEvents>();
        builder.Services.AddSingleton(sp => new TusDiskStore(TusDir(sp)));
        builder.Services.AddSingleton(sp => new UploadSweeper(sp.GetRequiredService<TusDiskStore>(), TusDir(sp), sp));
        builder.Services.AddHostedService<UploadSweepService>();
        if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 })
        {
            builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
            builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
            builder.Services.AddScoped<IStepStore, PostgresStepStore>();
            builder.Services.AddScoped<IRecordingEvents, QueueingRecordingEvents>();
        }
    }

    // Reading the options value throws OptionsValidationException when Storage:DataRoot is missing or relative.
    private static string TusDir(IServiceProvider sp) =>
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
                OnBeforeCreateAsync = ctx =>
                {
                    if (ctx.UploadLength == 0) ctx.FailRequest("An empty upload is not allowed.");
                    return Task.CompletedTask;
                },
                // The creator owns the upload. Anyone else gets 404, as if it did not exist.
                OnCreateCompleteAsync = ctx => File.WriteAllTextAsync(OwnerPath(dir, ctx.FileId), Tenant(ctx.HttpContext).Value, ctx.CancellationToken),
                OnAuthorizeAsync = async ctx =>
                {
                    if (ctx.FileId is null) return;
                    var owner = await ReadOwner(dir, ctx.FileId, ctx.CancellationToken);
                    if (owner is null || owner.Value != Tenant(ctx.HttpContext)) ctx.FailRequest(HttpStatusCode.NotFound);
                },
                OnFileCompleteAsync = ctx => Complete(ctx, store, dir),
            },
        })).RequireAuthorization(TatlAuth.AllowedPolicy);

        // Retry from Failed, from Done with an outdated transcript, or from a running state with no live job. A recording of another tenant is a 404.
        app.MapPost("/api/recordings/{id:guid}/retry", async (Guid id, HttpContext context,
            [Microsoft.AspNetCore.Mvc.FromServices] IRecordingRepository repository, [Microsoft.AspNetCore.Mvc.FromServices] IArtifactStore artifacts,
            [Microsoft.AspNetCore.Mvc.FromServices] IStepStore? steps) =>
        {
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, context.RequestAborted) is not { } recording) return Results.NotFound();
            // A Done recording runs again only when its transcript no longer matches its inputs (the locales changed).
            if (recording.State == RecordingState.Done && !await TatlRecordings.TranscriptOutdated(recording, artifacts, steps, context.RequestAborted))
                return Results.Conflict();
            return await repository.TryMarkQueuedForRetry(tenant, id, context.RequestAborted) ? Results.Accepted() : Results.Conflict();
        }).RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    private static TenantId Tenant(HttpContext context)
    {
        var caller = context.Caller();
        return new TenantId(caller.Provider, caller.UserId);
    }

    internal static string OwnerPath(string dir, string fileId) => Path.Combine(dir, fileId + ".owner");

    // The id comes from the URL. Only a plain id may reach the file system.
    internal static async Task<TenantId?> ReadOwner(string dir, string fileId, CancellationToken ct) =>
        fileId.All(c => char.IsAsciiLetterOrDigit(c) || c == '-') && File.Exists(OwnerPath(dir, fileId)) ? new TenantId(await File.ReadAllTextAsync(OwnerPath(dir, fileId), ct)) : null;

    // The request token is not used: a client disconnect must not leave a complete upload without a recording.
    private static async Task Complete(FileCompleteContext ctx, TusDiskStore store, string dir)
    {
        var id = await Finalize(ctx.FileId, ctx.HttpContext.RequestServices, store, dir, CancellationToken.None);
        if (id is { } recordingId) ctx.HttpContext.Response.Headers[RecordingHeader] = recordingId.ToString();
    }

    /// <summary>The recording id is derived from the upload id, so a repeat run finds the first result. Returns null when the upload is gone.</summary>
    internal static async Task<Guid?> Finalize(string fileId, IServiceProvider services, TusDiskStore store, string dir, CancellationToken ct)
    {
        if (await ReadOwner(dir, fileId, ct) is not { } tenant || await store.GetFileAsync(fileId, ct) is not { } file) return null;
        var metadata = await file.GetMetadataAsync(ct);
        string? Meta(string key) => metadata.TryGetValue(key, out var value) ? value.GetString(Encoding.UTF8) : null;

        var fileName = Path.GetFileName(Meta("filename") ?? "") is { Length: > 0 } n ? n : "recording";
        var now = DateTimeOffset.UtcNow;
        var parsed = RecordingFileName.Parse(fileName, now,
            TimeZoneInfo.FindSystemTimeZoneById(services.GetRequiredService<IConfiguration>()["Recordings:TimeZone"] ?? "Europe/Amsterdam"));
        // A browser sends milliseconds; a value outside the range of DateTimeOffset is ignored.
        var recordedAt = parsed.RecordedAt
            ?? (long.TryParse(Meta("lastModified"), NumberStyles.None, CultureInfo.InvariantCulture, out var ms) && ms is > 0 and < 253402300799000
                ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : now);
        var title = parsed.Title.Trim() is { Length: > 0 } t ? t[..Math.Min(t.Length, MaxTitleLength)] : "recording";

        var id = new Guid(MD5.HashData(Encoding.UTF8.GetBytes(fileId)));
        var repository = services.GetRequiredService<IRecordingRepository>();
        var recording = await repository.Get(tenant, id, ct);
        if (recording is null)
        {
            await using (var content = await file.GetContentAsync(ct))
            {
                await services.GetRequiredService<IArtifactStore>().Write(tenant, id, "original" + Extension(fileName), content, ct);
            }

            recording = new Recording(id, tenant, fileName, Meta("filetype") is { Length: > 0 } type ? type : "application/octet-stream",
                await store.GetUploadLengthAsync(fileId, ct) ?? 0, now, recordedAt, title, [], [], DefaultLocales, RecordingState.Uploaded, null);
            await repository.Add(recording, ct);
        }

        if (recording.State == RecordingState.Uploaded) await services.GetRequiredService<IRecordingEvents>().UploadCompleted(recording, ct);
        await store.DeleteFileAsync(fileId, ct);
        File.Delete(OwnerPath(dir, fileId));
        return id;
    }

    /// <summary>A short alphanumeric extension from the client file name, or none.</summary>
    private static string Extension(string fileName) =>
        Path.GetExtension(fileName) is { Length: > 1 and <= 10 } ext && ext.Skip(1).All(char.IsAsciiLetterOrDigit) ? ext.ToLowerInvariant() : "";
}

/// <summary>Finishes complete uploads that have no recording yet, then removes expired incomplete uploads and their owner files.</summary>
public class UploadSweeper(TusDiskStore store, string directory, IServiceProvider services)
{
    public string Directory { get; } = directory;

    public virtual async Task Sweep(CancellationToken ct)
    {
        await Recover(ct);
        foreach (var id in await store.GetExpiredFilesAsync(ct)) File.Delete(TatlUploads.OwnerPath(Directory, id));
        await store.RemoveExpiredFilesAsync(ct);
    }

    private async Task Recover(CancellationToken ct)
    {
        foreach (var owner in System.IO.Directory.GetFiles(Directory, "*.owner"))
        {
            var fileId = Path.GetFileNameWithoutExtension(owner);
            if (await store.GetUploadLengthAsync(fileId, ct) is not { } length || await store.GetUploadOffsetAsync(fileId, ct) != length) continue;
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
        using var timer = new PeriodicTimer(configuration.GetValue("Uploads:SweepInterval", TimeSpan.FromHours(1)));
        while (await timer.WaitForNextTickAsync(stoppingToken)) await SweepOnce(stoppingToken);
    }

    // One I/O error must not stop the host.
    private async Task SweepOnce(CancellationToken ct)
    {
        try { await sweeper.Sweep(ct); }
        catch (Exception e) when (!ct.IsCancellationRequested) { logger.LogError(e, "Upload sweep failed."); }
    }
}
