using System.Collections.Concurrent;
using System.Globalization;
using System.IO.Compression;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Host;

public static class TatlExport
{
    private const string RunningReason = "export-running";
    private const int BufferSize = 81920;
    private const int OpenAttempts = 3;

    private static readonly string[] Steps =
        ["convert", "transcribe", PipelineSteps.Correct, PipelineSteps.Speakers, PipelineSteps.Output, PipelineSteps.Finalize];

    private sealed record Stores([FromServices] IRecordingRepository Recordings, [FromServices] IRecordingJoins Joins,
        [FromServices] IArtifactStore Artifacts, [FromServices] IStepStore StepRecords, [FromServices] IOutputTypeRepository Types,
        [FromServices] IStepSettingsStore StepSettings, [FromServices] ISpeechConnectionStore Speech);

    private sealed record Item(Recording Recording, ExportedRecording Description);

    public static void MapTatlExport(this WebApplication app)
    {
        var running = new ConcurrentDictionary<TenantId, byte>();
        var version = VersionAt(AppContext.BaseDirectory);
        var group = app.MapGroup("/api/export").RequireAuthorization(TatlAuth.AllowedPolicy);

        group.MapGet("/size", async (HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            var tenant = TenantId.Of(context.Caller());
            var recordings = await repository.List(tenant, ct);
            long bytes = 0;
            foreach (var recording in recordings)
                bytes += (await artifacts.List(tenant, recording.Id, ct)).Where(f => ExportFormat.Includes(f.Name)).Sum(f => f.Size);
            context.Response.Headers.CacheControl = "no-store";
            return Results.Json(new { recordings = recordings.Count, bytes });
        });

        group.MapGet("", async (HttpContext context, [AsParameters] Stores stores, TimeProvider time, ILoggerFactory logs) =>
        {
            var tenant = TenantId.Of(context.Caller());
            if (!running.TryAdd(tenant, 0)) return Results.Json(new { reason = RunningReason }, statusCode: StatusCodes.Status409Conflict);
            try
            {
                await Send(context, tenant, stores, version, time.GetUtcNow(), logs.CreateLogger(typeof(TatlExport)));
                return Results.Empty;
            }
            finally
            {
                running.TryRemove(tenant, out _);
            }
        });
    }

    internal static string VersionAt(string appDirectory)
    {
        var file = Path.Combine(Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(appDirectory))!, "VERSION");
        return File.Exists(file) ? File.ReadAllText(file).Trim() : "dev";
    }

    private static async Task Send(HttpContext context, TenantId tenant, Stores stores, string version, DateTimeOffset now, ILogger logger)
    {
        var ct = context.RequestAborted;
        var recordings = (await stores.Recordings.List(tenant, ct)).OrderBy(r => r.UploadedAt).ThenBy(r => r.Id).ToList();
        var types = (await stores.Types.List(tenant, ct))
            .Select(t => new ExportedType(t.Id, t.Name, t.Instructions, t.StatusLine, t.UpdatedAt)).ToList();
        var steps = await stores.StepSettings.List(tenant, ct);
        var speech = await stores.Speech.Get(tenant, ct);

        context.Response.ContentType = "application/zip";
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers.ContentDisposition = new ContentDispositionHeaderValue("attachment")
            { FileName = $"Tatl export {now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)}.zip" }.ToString();
        context.Features.Get<IHttpBodyControlFeature>()!.AllowSynchronousIO = true;

        var zip = new ZipArchive(context.Response.Body, ZipArchiveMode.Create, leaveOpen: true);
        try
        {
            await AddJson(zip, ExportFormat.TypesEntry, new ExportedTypes(ExportFormat.Current, types), ct);
            await AddJson(zip, ExportFormat.StepsEntry, new ExportedStepSettings(ExportFormat.Current, steps), ct);
            await AddJson(zip, ExportFormat.SpeechEntry, new ExportedSpeech(ExportFormat.Current, speech?.Endpoint.ToString()), ct);
            var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var written = 0;
            foreach (var recording in recordings)
            {
                if (await AddItem(zip, folders, tenant, recording.Id, stores, ct)) written++;
            }

            await AddJson(zip, ExportFormat.ManifestEntry, new ExportManifest(ExportFormat.Current, version, now, written, types.Count), ct);
            zip.Dispose();
        }
        catch (Exception e)
        {
            if (!ct.IsCancellationRequested) logger.LogError(e, "The export failed. The connection is cut.");
            context.Abort();
        }
    }

    private static async Task<bool> AddItem(ZipArchive zip, HashSet<string> folders, TenantId tenant, Guid id, Stores stores, CancellationToken ct)
    {
        var files = new List<(string Name, Stream Content)>();
        try
        {
            if (await OpenItem(files, tenant, id, stores, ct) is not { } item) return false;

            var name = ExportFormat.FolderOf(item.Recording);
            var folder = name;
            for (var n = 2; !folders.Add(folder); n++) folder = $"{name} {n}";
            var path = $"{ExportFormat.ItemsFolder}{folder}/";

            var sent = new List<ExportedFile>();
            foreach (var (file, content) in files) sent.Add(await AddFile(zip, path, file, content, ct));

            await AddJson(zip, path + ExportFormat.RecordingEntry, item.Description with { Files = sent }, ct);
            return true;
        }
        finally
        {
            await Close(files);
        }
    }
    private static async Task<Item?> OpenItem(List<(string Name, Stream Content)> files, TenantId tenant, Guid id, Stores stores, CancellationToken ct)
    {
        for (var attempt = 1; ; attempt++)
        {
            if (await Describe(tenant, id, stores, ct) is not { } before) return null;
            foreach (var file in await stores.Artifacts.List(tenant, id, ct))
            {
                if (ExportFormat.Includes(file.Name) && await Open(stores.Artifacts, tenant, id, file.Name, ct) is { } content)
                    files.Add((file.Name, content));
            }

            if (await Describe(tenant, id, stores, ct) is not { } after) return null;
            if (ExportFormat.Write(before.Description).AsSpan().SequenceEqual(ExportFormat.Write(after.Description))) return after;
            if (attempt == OpenAttempts)
            {
                var opened = files.Select(f => f.Name).ToHashSet(StringComparer.Ordinal);
                var steps = after.Description.Steps.Where(s => opened.Contains(s.ArtifactName)).ToList();
                return after with { Description = after.Description with { Steps = steps } };
            }

            await Close(files);
        }
    }

    private static async Task<Item?> Describe(TenantId tenant, Guid id, Stores stores, CancellationToken ct)
    {
        var parts = await stores.Recordings.Parts(tenant, id, ct);
        var joinedFrom = await stores.Joins.PartsOf(tenant, id, ct);
        var steps = new List<ExportedStep>();
        foreach (var step in Steps)
        {
            if (await stores.StepRecords.Get(tenant, id, step, ct) is { } done)
                steps.Add(new ExportedStep(done.Step, done.Fingerprint, done.ArtifactName, done.CompletedAt));
        }

        if (await stores.Recordings.Get(tenant, id, ct) is not { } r) return null;

        return new Item(r, new ExportedRecording(ExportFormat.Current, r.Id, r.Title, r.UploadedAt,
            r.RecordedAt, r.Attendees, r.Tags, r.Locales, r.State, r.FailureReason, r.FailureDetail, r.DetailsConfirmed, r.TypeId,
            r.ProcessedAt, r.FileName, r.ContentType, r.SizeBytes, parts, steps, joinedFrom, []));
    }

    private static async Task Close(List<(string Name, Stream Content)> files)
    {
        foreach (var (_, content) in files) await content.DisposeAsync();
        files.Clear();
    }

    private static async Task<Stream?> Open(IArtifactStore artifacts, TenantId tenant, Guid id, string name, CancellationToken ct)
    {
        try
        {
            return await artifacts.OpenRead(tenant, id, name, ct);
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            return null;
        }
    }

    private static async Task<ExportedFile> AddFile(ZipArchive zip, string path, string name, Stream content, CancellationToken ct)
    {
        var audio = name == ArtifactNames.Wav || name.StartsWith("original", StringComparison.Ordinal);
        await using var entry = zip.CreateEntry(path + name, audio ? CompressionLevel.NoCompression : CompressionLevel.Optimal).Open();
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[BufferSize];
        long size = 0;
        int read;
        while ((read = await content.ReadAsync(buffer, ct)) > 0)
        {
            hash.AppendData(buffer, 0, read);
            await entry.WriteAsync(buffer.AsMemory(0, read), ct);
            size += read;
        }

        return new ExportedFile(name, size, Convert.ToHexStringLower(hash.GetHashAndReset()));
    }

    private static async Task AddJson<T>(ZipArchive zip, string name, T value, CancellationToken ct)
    {
        await using var entry = zip.CreateEntry(name, CompressionLevel.Optimal).Open();
        await entry.WriteAsync(ExportFormat.Write(value), ct);
    }
}
