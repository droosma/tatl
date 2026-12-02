using System.Globalization;
using System.Text;
using tusdotnet;
using tusdotnet.Models;
using tusdotnet.Models.Configuration;
using tusdotnet.Stores;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Host;

/// <summary>Resumable upload (tus) at /api/uploads. A finished upload becomes a Recording in state Uploaded.</summary>
public static class TatlUploads
{
    public const string RecordingHeader = "X-Tatl-Recording";

    public static void AddTatlRecordings(this WebApplicationBuilder builder)
    {
        var dataRoot = builder.Configuration["Storage:DataRoot"] ?? "data";
        builder.Services.AddSingleton<IArtifactStore>(new DiskArtifactStore(dataRoot));
        builder.Services.AddSingleton<IRecordingEvents, NoopRecordingEvents>();
        if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 })
        {
            builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
        }
    }

    public static void MapTatlUploads(this WebApplication app)
    {
        var dataRoot = Path.GetFullPath(app.Configuration["Storage:DataRoot"] ?? "data", app.Environment.ContentRootPath);
        var tusDir = Directory.CreateDirectory(Path.Combine(dataRoot, ".tus")).FullName;
        var store = new TusDiskStore(tusDir);

        app.MapTus("/api/uploads", _ => Task.FromResult(new DefaultTusConfiguration
        {
            Store = store,
            Events = new Events { OnFileCompleteAsync = ctx => Complete(ctx, store) },
        })).RequireAuthorization(TatlAuth.AllowedPolicy);

        // Only the owner sees a recording: the tenant comes from the login, never from the request.
        app.MapGet("/api/recordings/{id:guid}", async (Guid id, HttpContext context, [Microsoft.AspNetCore.Mvc.FromServices] IRecordingRepository repository) =>
            await repository.Get(Tenant(context), id, context.RequestAborted) is { } recording ? Results.Ok(recording) : Results.NotFound())
            .RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    private static TenantId Tenant(HttpContext context)
    {
        var caller = context.Caller();
        return new TenantId(caller.Provider, caller.UserId);
    }

    private static async Task Complete(FileCompleteContext ctx, TusDiskStore store)
    {
        var http = ctx.HttpContext;
        var ct = ctx.CancellationToken;
        var tenant = Tenant(http);
        var file = await ctx.GetFileAsync();
        var metadata = await file.GetMetadataAsync(ct);
        string? Meta(string key) => metadata.TryGetValue(key, out var value) ? value.GetString(Encoding.UTF8) : null;

        var fileName = Path.GetFileName(Meta("filename") ?? "") is { Length: > 0 } n ? n : "recording";
        var now = DateTimeOffset.UtcNow;
        var parsed = RecordingFileName.Parse(fileName, now, TimeZoneInfo.Local);
        var recordedAt = parsed.RecordedAt
            ?? (long.TryParse(Meta("lastModified"), NumberStyles.None, CultureInfo.InvariantCulture, out var ms) && ms > 0
                ? DateTimeOffset.FromUnixTimeMilliseconds(ms) : null);

        var id = Guid.NewGuid();
        await using (var content = await file.GetContentAsync(ct))
        {
            await http.RequestServices.GetRequiredService<IArtifactStore>().Write(tenant, id, "original" + Extension(fileName), content, ct);
        }

        var recording = new Recording(id, tenant, fileName, Meta("filetype") is { Length: > 0 } type ? type : "application/octet-stream",
            await store.GetUploadLengthAsync(ctx.FileId, ct) ?? 0, now, recordedAt, parsed.Title, [], [], "", RecordingState.Uploaded, null);
        await http.RequestServices.GetRequiredService<IRecordingRepository>().Add(recording, ct);
        await store.DeleteFileAsync(ctx.FileId, ct);
        await http.RequestServices.GetRequiredService<IRecordingEvents>().UploadCompleted(recording, ct);
        http.Response.Headers[RecordingHeader] = id.ToString();
    }

    /// <summary>A short alphanumeric extension from the client file name, or none.</summary>
    private static string Extension(string fileName) =>
        Path.GetExtension(fileName) is { Length: > 1 and <= 10 } ext && ext.Skip(1).All(char.IsAsciiLetterOrDigit) ? ext.ToLowerInvariant() : "";
}
