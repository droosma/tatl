using System.Globalization;
using System.Net;
using System.Text;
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

    public static void AddTatlRecordings(this WebApplicationBuilder builder)
    {
        var dataRoot = builder.Configuration["Storage:DataRoot"] ?? "data";
        builder.Services.AddSingleton<IArtifactStore>(new DiskArtifactStore(dataRoot));
        builder.Services.AddSingleton<IRecordingEvents, NoopRecordingEvents>();
        var dataRootFull = Path.GetFullPath(dataRoot, builder.Environment.ContentRootPath);
        var tusDir = Directory.CreateDirectory(Path.Combine(dataRootFull, ".tus")).FullName;
        var store = new TusDiskStore(tusDir);
        builder.Services.AddSingleton(store);
        builder.Services.AddSingleton(new UploadSweeper(store, tusDir));
        builder.Services.AddHostedService<UploadSweepService>();
        if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 })
        {
            builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
            builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
            builder.Services.AddScoped<IRecordingEvents, QueueingRecordingEvents>();
        }
    }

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
            Events = new Events
            {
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

        // Only the owner sees a recording: the tenant comes from the login, never from the request.
        app.MapGet("/api/recordings/{id:guid}", async (Guid id, HttpContext context, [Microsoft.AspNetCore.Mvc.FromServices] IRecordingRepository repository) =>
            await repository.Get(Tenant(context), id, context.RequestAborted) is { } recording ? Results.Ok(recording) : Results.NotFound())
            .RequireAuthorization(TatlAuth.AllowedPolicy);

        // Retry only from Failed. A recording of another tenant is a 404.
        app.MapPost("/api/recordings/{id:guid}/retry", async (Guid id, HttpContext context,
            [Microsoft.AspNetCore.Mvc.FromServices] IRecordingRepository repository, [Microsoft.AspNetCore.Mvc.FromServices] IJobQueue jobs) =>
        {
            if (await repository.Get(Tenant(context), id, context.RequestAborted) is not { } recording) return Results.NotFound();
            if (recording.State != RecordingState.Failed) return Results.Conflict();
            await RecordingQueue.Queue(recording, repository, jobs, context.RequestAborted);
            return Results.Accepted();
        }).RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    private static TenantId Tenant(HttpContext context)
    {
        var caller = context.Caller();
        return new TenantId(caller.Provider, caller.UserId);
    }

    internal static string OwnerPath(string dir, string fileId) => Path.Combine(dir, fileId + ".owner");

    internal static async Task<TenantId?> ReadOwner(string dir, string fileId, CancellationToken ct) =>
        File.Exists(OwnerPath(dir, fileId)) ? new TenantId(await File.ReadAllTextAsync(OwnerPath(dir, fileId), ct)) : null;

    private static async Task Complete(FileCompleteContext ctx, TusDiskStore store, string dir)
    {
        var http = ctx.HttpContext;
        var ct = ctx.CancellationToken;
        var tenant = await ReadOwner(dir, ctx.FileId, ct) ?? Tenant(http);
        var file = await ctx.GetFileAsync();
        var metadata = await file.GetMetadataAsync(ct);
        string? Meta(string key) => metadata.TryGetValue(key, out var value) ? value.GetString(Encoding.UTF8) : null;

        var fileName = Path.GetFileName(Meta("filename") ?? "") is { Length: > 0 } n ? n : "recording";
        var now = DateTimeOffset.UtcNow;
        var parsed = RecordingFileName.Parse(fileName, now,
            TimeZoneInfo.FindSystemTimeZoneById(http.RequestServices.GetRequiredService<IConfiguration>()["Recordings:TimeZone"] ?? "Europe/Amsterdam"));
        var recordedAt = parsed.RecordedAt
            ?? (long.TryParse(Meta("lastModified"), NumberStyles.None, CultureInfo.InvariantCulture, out var ms) && ms > 0
                ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : null);

        var id = Guid.NewGuid();
        await using (var content = await file.GetContentAsync(ct))
        {
            await http.RequestServices.GetRequiredService<IArtifactStore>().Write(tenant, id, "original" + Extension(fileName), content, ct);
        }

        var recording = new Recording(id, tenant, fileName, Meta("filetype") is { Length: > 0 } type ? type : "application/octet-stream",
            await store.GetUploadLengthAsync(ctx.FileId, ct) ?? 0, now, recordedAt, parsed.Title, [], [], DefaultLocales, RecordingState.Uploaded, null);
        await http.RequestServices.GetRequiredService<IRecordingRepository>().Add(recording, ct);
        await store.DeleteFileAsync(ctx.FileId, ct);
        File.Delete(OwnerPath(dir, ctx.FileId));
        await http.RequestServices.GetRequiredService<IRecordingEvents>().UploadCompleted(recording, ct);
        http.Response.Headers[RecordingHeader] = id.ToString();
    }

    /// <summary>A short alphanumeric extension from the client file name, or none.</summary>
    private static string Extension(string fileName) =>
        Path.GetExtension(fileName) is { Length: > 1 and <= 10 } ext && ext.Skip(1).All(char.IsAsciiLetterOrDigit) ? ext.ToLowerInvariant() : "";
}

/// <summary>Removes expired incomplete uploads and their owner files.</summary>
public sealed class UploadSweeper(TusDiskStore store, string directory)
{
    public string Directory { get; } = directory;

    public async Task Sweep(CancellationToken ct)
    {
        foreach (var id in await store.GetExpiredFilesAsync(ct)) File.Delete(TatlUploads.OwnerPath(Directory, id));
        await store.RemoveExpiredFilesAsync(ct);
    }
}

public sealed class UploadSweepService(UploadSweeper sweeper, IConfiguration configuration) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(configuration.GetValue("Uploads:SweepInterval", TimeSpan.FromHours(1)));
        while (await timer.WaitForNextTickAsync(stoppingToken)) await sweeper.Sweep(stoppingToken);
    }
}
