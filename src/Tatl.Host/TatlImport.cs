using System.Data.Common;
using System.IO.Compression;
using System.IO.Hashing;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Npgsql;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using tusdotnet;
using tusdotnet.Interfaces;
using tusdotnet.Models;
using tusdotnet.Models.Configuration;
using tusdotnet.Models.Expiration;
using tusdotnet.Stores;

namespace Tatl.Host;

public interface IDiskSpace
{
    long FreeBytes(string path);
}

internal sealed class DriveDiskSpace : IDiskSpace
{
    public long FreeBytes(string path) => new DriveInfo(path).AvailableFreeSpace;
}

public interface IImportStopper
{
    Task Stop(TenantId tenant, CancellationToken ct);
}

public static class TatlImport
{
    private const string Running = "import-running";

    public static void AddTatlImport(this WebApplicationBuilder b)
    {
        b.Services.TryAddSingleton<IDiskSpace, DriveDiskSpace>();
        b.Services.TryAddSingleton<IUploadFiles, DiskUploadFiles>();
        b.Services.AddSingleton<Imports>();
        b.Services.AddSingleton<IImportStopper>(sp => sp.GetRequiredService<Imports>());
        b.Services.AddHostedService<ImportRunner>();
        if (b.Configuration.GetConnectionString("Tatl") is { Length: > 0 }) b.Services.AddScoped<IImportStore, PostgresImport>();
    }

    public static void MapTatlImport(this WebApplication app)
    {
        var imports = app.Services.GetRequiredService<Imports>();
        var expiration = app.Configuration.GetValue("Uploads:Expiration", TimeSpan.FromHours(24));

        app.MapTus("/api/import/upload", _ => Task.FromResult(new DefaultTusConfiguration
        {
            Store = imports.Store,
            Expiration = new AbsoluteExpiration(expiration),
            AllowedExtensions = TusExtensions.All.Except(TusExtensions.Concatenation, TusExtensions.CreationDeferLength),
            Events = new Events
            {
                OnBeforeCreateAsync = async ctx =>
                {
                    if (ctx.UploadLength == 0) ctx.FailRequest("An empty upload is not allowed.");
                    else if (await imports.Current(Tenant(ctx.HttpContext), ctx.CancellationToken) is { } job && Imports.Active(job)) ctx.FailRequest(HttpStatusCode.Conflict, Running);
                    else if (ctx.UploadLength > imports.Room()) ctx.FailRequest(HttpStatusCode.RequestEntityTooLarge, ImportReasons.DiskFull);
                },
                OnCreateCompleteAsync = ctx => imports.Created(Tenant(ctx.HttpContext), ctx.FileId, ctx.CancellationToken),
                OnAuthorizeAsync = async ctx =>
                {
                    if (ctx.FileId is null) return;
                    var owner = await TatlUploads.ReadOwner(imports.Directory, ctx.FileId, ctx.CancellationToken);
                    if (owner is null || owner != Tenant(ctx.HttpContext)) ctx.FailRequest(HttpStatusCode.NotFound);
                },
                OnFileCompleteAsync = ctx =>
                {
                    imports.Uploaded(Tenant(ctx.HttpContext), ctx.FileId);
                    return Task.CompletedTask;
                },
            },
        })).RequireAuthorization(TatlAuth.AllowedPolicy);

        var group = app.MapGroup("/api/import").RequireAuthorization(TatlAuth.AllowedPolicy);

        group.MapGet("", async (HttpContext context, [FromServices] ISpeechConnectionStore? speech, [FromServices] IClaudeConnectionStore? claude) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            context.Response.Headers.CacheControl = "no-store";
            if (await imports.Current(tenant, ct) is not { State: var state }) return Results.NotFound();
            return Results.Json(new
            {
                phase = state.Phase,
                done = state.Done,
                total = state.Total,
                added = state.Added,
                alreadyThere = state.AlreadyThere,
                problems = state.Problems,
                reason = state.Reason,
                speechEndpoint = state.SpeechEndpoint,
                speechKeyMissing = speech is null || await speech.Get(tenant, ct) is null,
                claudeTokenMissing = claude is null || await claude.Get(tenant, ct) is null,
            });
        });

        group.MapDelete("", async (HttpContext context) =>
        {
            await imports.Stop(Tenant(context), CancellationToken.None);
            return Results.NoContent();
        });
    }

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());
}

internal static class ImportPhases
{
    public const string Uploading = "uploading", Reading = "reading", Done = "done", Refused = "refused";
}

internal static class ImportReasons
{
    public const string NotAZip = "not-a-zip", NoManifest = "no-manifest", NewerFormat = "newer-format", UnknownFile = "unknown-file",
        BadPath = "bad-path", DuplicateFile = "duplicate-file", Link = "link", ContentMismatch = "content-mismatch", Damaged = "damaged",
        JsonTooLarge = "json-too-large", ValueOverLimit = "value-over-limit", DiskFull = "disk-full", Expired = "upload-expired", Failed = "failed";

    public const string MissingFile = "missing-file", HashMismatch = "hash-mismatch", BadValue = "bad-value", NotAdded = "not-added";
}

internal sealed record ImportProblem(string Folder, string Reason);

internal sealed record ImportState(string Phase, int Done, int Total, int Added, int AlreadyThere, IReadOnlyList<ImportProblem> Problems, string? Reason, string? SpeechEndpoint)
{
    public static ImportState New => new(ImportPhases.Uploading, 0, 0, 0, 0, [], null, null);
}

internal sealed record ImportJob(string Owner, string FileId, ImportState State, Guid? Adding = null, IReadOnlyList<Guid>? AddedIds = null);

internal sealed class Imports : IImportStopper
{
    private const string StateSuffix = ".state";
    private const string LooseSuffix = ".loose";
    private const long DefaultReserve = 1L << 30;

    private sealed record Run(TenantId Tenant, CancellationTokenSource Stop, TaskCompletionSource Ended);

    private readonly Lock gate = new();
    private readonly IDiskSpace disk;
    private readonly IUploadFiles files;
    private readonly IServiceScopeFactory scopes;
    private readonly long reserve;
    private readonly Lazy<string> directory;
    private readonly Lazy<TusDiskStore> store;
    private Run? running;

    public Imports(IOptions<TatlStorageOptions> storage, IConfiguration configuration, IDiskSpace disk, IServiceScopeFactory scopes, IUploadFiles files)
    {
        this.disk = disk;
        this.files = files;
        this.scopes = scopes;
        reserve = configuration.GetValue("Import:DiskReserveBytes", DefaultReserve);
        directory = new(() => System.IO.Directory.CreateDirectory(Path.Combine(storage.Value.DataRoot, ".imports")).FullName);
        store = new(() => new TusDiskStore(Directory));
    }

    public string Directory => directory.Value;
    public TusDiskStore Store => store.Value;
    public SemaphoreSlim Wake { get; } = new(0);

    public static bool Active(ImportJob job) => job.State.Phase is ImportPhases.Uploading or ImportPhases.Reading;

    public long Room() => disk.FreeBytes(Directory) - reserve;

    public string ZipPath(ImportJob job) => Path.Combine(Directory, job.FileId);

    private static string Key(TenantId tenant) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(tenant.ToString())).AsSpan(0, 16));

    private string StatePath(TenantId tenant) => Path.Combine(Directory, Key(tenant) + StateSuffix);

    private string LoosePath(TenantId tenant, Guid id) => Path.Combine(Directory, $"{Key(tenant)}.{id:N}{LooseSuffix}");

    public void MayBeLoose(TenantId tenant, Guid id) => File.WriteAllText(LoosePath(tenant, id), tenant.ToString());

    public async Task<IReadOnlyList<(TenantId Tenant, Guid Id)>> Loose(CancellationToken ct)
    {
        var loose = new List<(TenantId, Guid)>();
        foreach (var file in files.List(Directory, "*" + LooseSuffix))
        {
            if (await UploadFileRules.ReadIfThere(file, ct) is { } owner)
                loose.Add((TenantId.Parse(owner), Guid.Parse(Path.GetFileNameWithoutExtension(file).Split('.')[1])));
        }

        return loose;
    }

    private ImportJob? Read(string path) => File.Exists(path) ? JsonSerializer.Deserialize<ImportJob>(File.ReadAllBytes(path)) : null;

    private void Write(ImportJob job)
    {
        var path = StatePath(TenantId.Parse(job.Owner));
        File.WriteAllBytes(path + ".tmp", JsonSerializer.SerializeToUtf8Bytes(job));
        File.Move(path + ".tmp", path, overwrite: true);
    }

    public IReadOnlyList<ImportJob> All()
    {
        lock (gate) return [.. System.IO.Directory.GetFiles(Directory, "*" + StateSuffix).Select(Read).OfType<ImportJob>()];
    }

    public ImportJob? Update(TenantId tenant, string fileId, Func<ImportJob, ImportJob> change)
    {
        lock (gate)
        {
            if (Read(StatePath(tenant)) is not { } job || job.FileId != fileId) return null;
            var next = change(job);
            Write(next);
            return next;
        }
    }

    public async Task<ImportJob?> Current(TenantId tenant, CancellationToken ct)
    {
        ImportJob? job;
        lock (gate) job = Read(StatePath(tenant));
        if (job?.State.Phase != ImportPhases.Uploading) return job;

        if (await files.ProgressIfThere(Store, job.FileId, ct) is not { } upload)
        {
            lock (gate)
            {
                if (Read(StatePath(tenant))?.FileId == job.FileId) File.Delete(StatePath(tenant));
            }

            return null;
        }

        if (upload.Offset == upload.Length)
        {
            Uploaded(tenant, job.FileId);
        }
        else if (upload.Expires < DateTimeOffset.UtcNow)
        {
            Finish(tenant, job.FileId, ImportPhases.Refused, ImportReasons.Expired);
            await DeleteUpload(job.FileId, ct);
        }

        lock (gate) return Read(StatePath(tenant));
    }

    public async Task Created(TenantId tenant, string fileId, CancellationToken ct)
    {
        bool taken;
        lock (gate)
        {
            File.WriteAllText(TatlUploads.OwnerPath(Directory, fileId), tenant.ToString());
            taken = Read(StatePath(tenant)) is { } job && Active(job);
            if (!taken) Write(new ImportJob(tenant.ToString(), fileId, ImportState.New));
        }

        if (taken) await DeleteUpload(fileId, ct);
    }

    public void Uploaded(TenantId tenant, string fileId)
    {
        Update(tenant, fileId, job => job.State.Phase == ImportPhases.Uploading ? job with { State = job.State with { Phase = ImportPhases.Reading } } : job);
        Wake.Release();
    }

    public void Finish(TenantId tenant, string fileId, string phase, string? reason) =>
        Update(tenant, fileId, job => job with { State = job.State with { Phase = phase, Reason = reason }, Adding = null });

    public async Task DeleteUpload(string fileId, CancellationToken ct)
    {
        if (await Store.FileExistAsync(fileId, ct)) await Store.DeleteFileAsync(fileId, ct);
        File.Delete(TatlUploads.OwnerPath(Directory, fileId));
    }

    public async Task DeleteLeftovers(CancellationToken ct)
    {
        foreach (var owner in files.List(Directory, "*.owner"))
        {
            if (await UploadFileRules.ReadIfThere(owner, ct) is not { } text) continue;
            var tenant = TenantId.Parse(text);
            var fileId = Path.GetFileNameWithoutExtension(owner);
            bool needed;
            lock (gate)
                needed = Read(StatePath(tenant)) is { } job && job.FileId == fileId && Active(job);
            if (!needed) await DeleteUpload(fileId, ct);
        }
    }

    public (ImportJob Job, CancellationToken Token, IDisposable End)? Begin(ImportJob found, CancellationToken host)
    {
        var tenant = TenantId.Parse(found.Owner);
        lock (gate)
        {
            if (Read(StatePath(tenant)) is not { State.Phase: ImportPhases.Reading } job || job.FileId != found.FileId) return null;
            var run = new Run(tenant, CancellationTokenSource.CreateLinkedTokenSource(host), new(TaskCreationOptions.RunContinuationsAsynchronously));
            running = run;
            return (job, run.Stop.Token, new Ending(this, run));
        }
    }

    private sealed class Ending(Imports owner, Run run) : IDisposable
    {
        public void Dispose()
        {
            lock (owner.gate) owner.running = null;
            run.Stop.Dispose();
            run.Ended.TrySetResult();
        }
    }

    public async Task Stop(TenantId tenant, CancellationToken ct)
    {
        ImportJob? job;
        Task ended = Task.CompletedTask;
        lock (gate)
        {
            job = Read(StatePath(tenant));
            File.Delete(StatePath(tenant));
            if (running is { } run && run.Tenant == tenant)
            {
                run.Stop.Cancel();
                ended = run.Ended.Task;
            }
        }

        await ended.WaitAsync(ct);
        if (job?.Adding is { } half)
        {
            using var scope = scopes.CreateScope();
            await RemoveLooseFiles(scope.ServiceProvider, tenant, half, ct);
        }

        await TatlUploads.DeleteUploads(tenant, files, Store, Directory, ct);
    }

    public async Task RemoveLooseFiles(IServiceProvider services, TenantId tenant, Guid id, CancellationToken ct)
    {
        if (await services.GetRequiredService<IRecordingRepository>().Get(tenant, id, ct) is null)
            await services.GetRequiredService<IArtifactStore>().DeleteAll(tenant, id, ct);
        File.Delete(LoosePath(tenant, id));
    }
}

internal sealed class ImportRunner(Imports imports, IServiceScopeFactory scopes, IConfiguration configuration, ILogger<ImportRunner> logger) : BackgroundService
{
    private const int Attempts = 3;
    private const int DiskFullError = 28;

    private readonly Dictionary<string, (int Done, int Count)> failures = [];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await Task.Yield();
        var interval = configuration.GetValue("Import:SweepInterval", TimeSpan.FromMinutes(1));
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await Sweep(stoppingToken);
                await imports.Wake.WaitAsync(interval, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception e)
            {
                logger.LogError(e, "The import sweep failed.");
                await Task.Delay(interval, stoppingToken);
            }
        }
    }

    private async Task Sweep(CancellationToken ct)
    {
        foreach (var found in imports.All())
        {
            if (await imports.Current(TenantId.Parse(found.Owner), ct) is { State.Phase: ImportPhases.Reading } job) await Process(job, ct);
        }

        await RemoveLooseFiles(ct);
        await imports.DeleteLeftovers(ct);
    }

    private async Task RemoveLooseFiles(CancellationToken ct)
    {
        foreach (var (tenant, id) in await imports.Loose(ct))
        {
            try
            {
                using var scope = scopes.CreateScope();
                await imports.RemoveLooseFiles(scope.ServiceProvider, tenant, id, ct);
            }
            catch (Exception e) when (!ct.IsCancellationRequested)
            {
                logger.LogError(e, "The removal of loose files of user {UserId} failed.", tenant.UserId);
            }
        }
    }

    private async Task Process(ImportJob found, CancellationToken host)
    {
        if (imports.Begin(found, host) is not var (job, ct, end)) return;
        using (end)
        {
            var tenant = TenantId.Parse(job.Owner);
            try
            {
                using var scope = scopes.CreateScope();
                await new ImportReading(imports, scope.ServiceProvider, tenant, job.FileId).Run(job, ct);
                imports.Finish(tenant, job.FileId, ImportPhases.Done, null);
            }
            catch (Exception) when (ct.IsCancellationRequested)
            {
                return;
            }
            catch (ImportRefusedException e)
            {
                imports.Finish(tenant, job.FileId, ImportPhases.Refused, e.Reason);
            }
            catch (IOException e) when ((e.HResult & 0xFFFF) == DiskFullError || imports.Room() <= 0)
            {
                logger.LogError(e, "The disk is full. The import of user {UserId} stops.", tenant.UserId);
                imports.Finish(tenant, job.FileId, ImportPhases.Refused, ImportReasons.DiskFull);
            }
            catch (Exception e)
            {
                logger.LogError(e, "The import of user {UserId} failed.", tenant.UserId);
                var done = imports.Update(tenant, job.FileId, j => j)?.State.Done ?? 0;
                var before = failures.GetValueOrDefault(job.FileId);
                failures[job.FileId] = (done, done > before.Done ? 1 : before.Count + 1);
                if (failures[job.FileId].Count < Attempts) return;
                imports.Finish(tenant, job.FileId, ImportPhases.Refused, ImportReasons.Failed);
            }

            failures.Remove(job.FileId);
            await imports.DeleteUpload(job.FileId, CancellationToken.None);
        }
    }
}

internal sealed class ImportRefusedException(string reason, Exception? inner = null) : Exception(reason, inner)
{
    public string Reason { get; } = reason;
}

internal sealed class ImportItemException(string reason) : Exception(reason)
{
    public string Reason { get; } = reason;
}

internal sealed class ImportReading(Imports imports, IServiceProvider services, TenantId tenant, string fileId)
{
    private const int MaxJsonBytes = 5 * 1024 * 1024;
    private const int BufferSize = 81920;
    private const int MaxAttendees = 30;
    private const int MaxTags = 20;
    private const int UnixTypeMask = 0xF000, UnixLink = 0xA000;

    private sealed record Item(string Folder, Guid? Id, IReadOnlyList<Guid> JoinedFrom);

    private sealed record Contents(IReadOnlyList<Item> Items, ExportedTypes? Types, ExportedStepSettings? Steps, string? SpeechEndpoint);

    private readonly IImportStore import = services.GetRequiredService<IImportStore>();
    private readonly IRecordingRepository recordings = services.GetRequiredService<IRecordingRepository>();
    private readonly IArtifactStore artifacts = services.GetRequiredService<IArtifactStore>();
    private readonly HashSet<Guid> added = [];

    public async Task Run(ImportJob job, CancellationToken ct)
    {
        added.UnionWith(job.AddedIds ?? []);
        using var zip = Open(job);
        var entries = Names(zip);
        var contents = await Inspect(entries, ct);
        Set(j => j with { State = j.State with { Total = contents.Items.Count, SpeechEndpoint = contents.SpeechEndpoint } });
        var types = await import.AddTypes(tenant, contents.Types?.Types ?? [], TatlTypes.Seed, ct);
        await import.AddStepSettings(tenant, contents.Steps?.Steps ?? [], ct);

        foreach (var item in contents.Items.Skip(job.State.Done))
        {
            ct.ThrowIfCancellationRequested();
            await Add(entries, item, types, job.Adding, ct);
        }

        foreach (var item in contents.Items.Where(i => i.Id is not null && i.JoinedFrom.Count > 0))
        {
            var parts = new List<Guid>();
            foreach (var part in item.JoinedFrom) parts.Add(await import.TargetId(tenant, part, ct));
            var joined = await import.TargetId(tenant, item.Id!.Value, ct);
            // A join hides its parts and changes the joined recording, so a file must not link what was there before.
            if (added.Contains(joined) && parts.All(added.Contains)) await import.Join(tenant, joined, parts, ct);
        }
    }

    private ZipArchive Open(ImportJob job)
    {
        var file = new FileStream(imports.ZipPath(job), FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            var zip = new ZipArchive(file, ZipArchiveMode.Read);
            _ = zip.Entries.Count;
            return zip;
        }
        catch (InvalidDataException e)
        {
            file.Dispose();
            throw new ImportRefusedException(ImportReasons.NotAZip, e);
        }
    }

    private void Set(Func<ImportJob, ImportJob> change) => imports.Update(tenant, fileId, change);

    private static Dictionary<string, ZipArchiveEntry> Names(ZipArchive zip)
    {
        var entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.Ordinal);
        foreach (var entry in zip.Entries)
        {
            var name = entry.FullName;
            var folder = name.EndsWith('/') && entry.Length == 0;
            var parts = (folder ? name[..^1] : name).Split('/');
            if (name.Contains('\\') || name.Contains('\0') || parts.Any(p => p is "" or "." or "..")) throw new ImportRefusedException(ImportReasons.BadPath);
            if (((entry.ExternalAttributes >> 16) & UnixTypeMask) == UnixLink) throw new ImportRefusedException(ImportReasons.Link);
            if (!entries.TryAdd(name, entry)) throw new ImportRefusedException(ImportReasons.DuplicateFile);

            var known = folder
                ? parts[0] is "items" or "settings" && parts.Length <= 2
                : name is ExportFormat.ManifestEntry or ExportFormat.TypesEntry or ExportFormat.StepsEntry or ExportFormat.SpeechEntry
                    || (parts is ["items", _, var file] && (file == ExportFormat.RecordingEntry || ExportFormat.Includes(file)));
            if (!known) throw new ImportRefusedException(ImportReasons.UnknownFile);
        }

        return entries;
    }

    private async Task<Contents> Inspect(Dictionary<string, ZipArchiveEntry> entries, CancellationToken ct)
    {
        if (!entries.ContainsKey(ExportFormat.ManifestEntry)) throw new ImportRefusedException(ImportReasons.NoManifest);

        foreach (var entry in entries.Values) await Verify(entry, ct);

        Json<ExportManifest>(entries, ExportFormat.ManifestEntry);
        var types = Json<ExportedTypes>(entries, ExportFormat.TypesEntry);
        var steps = Json<ExportedStepSettings>(entries, ExportFormat.StepsEntry);
        var speech = Json<ExportedSpeech>(entries, ExportFormat.SpeechEntry);

        if (types?.Types.Any(t => new[] { t.Name, t.Instructions, t.StatusLine }.Any(v => v?.Contains('\0') == true)) == true)
            throw new ImportRefusedException(ImportReasons.ValueOverLimit);
        if (entries.Any(e => e.Key.EndsWith("/" + JoinManifest.Name, StringComparison.Ordinal) && e.Value.Length > MaxJsonBytes))
            throw new ImportRefusedException(ImportReasons.JsonTooLarge);

        var items = new List<Item>();
        foreach (var folder in entries.Keys.Where(n => !n.EndsWith('/') && n.StartsWith(ExportFormat.ItemsFolder, StringComparison.Ordinal))
            .Select(n => n.Split('/')[1]).Distinct(StringComparer.Ordinal))
        {
            var recording = Recording(entries, folder);
            if (recording is not null) CheckLimits(recording);
            items.Add(new Item(folder, recording?.Id, recording?.JoinedFrom ?? []));
        }

        var endpoint = SpeechSettings.TryParseEndpoint(speech?.Endpoint, out var parsed) ? parsed.ToString() : null;
        return new Contents(items, types, steps, endpoint);
    }

    private static async Task Verify(ZipArchiveEntry entry, CancellationToken ct)
    {
        var crc = new Crc32();
        var buffer = new byte[BufferSize];
        long size = 0;
        try
        {
            await using var content = entry.Open();
            int read;
            while ((read = await content.ReadAsync(buffer, ct)) > 0)
            {
                size += read;
                if (size > entry.Length) throw new ImportRefusedException(ImportReasons.ContentMismatch);
                crc.Append(buffer.AsSpan(0, read));
            }
        }
        catch (InvalidDataException e)
        {
            throw new ImportRefusedException(ImportReasons.Damaged, e);
        }

        if (size != entry.Length || crc.GetCurrentHashAsUInt32() != entry.Crc32) throw new ImportRefusedException(ImportReasons.ContentMismatch);
    }

    private static T? Json<T>(Dictionary<string, ZipArchiveEntry> entries, string name) where T : class
    {
        if (!entries.TryGetValue(name, out var entry)) return null;
        if (entry.Length > MaxJsonBytes) throw new ImportRefusedException(ImportReasons.JsonTooLarge);
        try
        {
            using var content = entry.Open();
            return ExportFormat.Read<T>(content);
        }
        catch (ExportFormatException e)
        {
            throw new ImportRefusedException(e.Problem == ExportProblem.NewerFormat ? ImportReasons.NewerFormat : ImportReasons.Damaged, e);
        }
    }

    private static ExportedRecording? Recording(Dictionary<string, ZipArchiveEntry> entries, string folder)
    {
        try
        {
            return Json<ExportedRecording>(entries, $"{ExportFormat.ItemsFolder}{folder}/{ExportFormat.RecordingEntry}");
        }
        catch (ImportRefusedException e) when (e.Reason == ImportReasons.Damaged)
        {
            return null;
        }
    }

    private static void CheckLimits(ExportedRecording r)
    {
        var joined = r.JoinedFrom.Count > 0;
        IEnumerable<RecordingPatch> patches =
        [
            new(null, false, r.Title, null, null, r.Locales),
            .. r.Attendees.Chunk(joined ? MaxAttendees : int.MaxValue).Select(a => new RecordingPatch(null, false, null, a, null, null)),
            .. r.Tags.Chunk(joined ? MaxTags : int.MaxValue).Select(t => new RecordingPatch(null, false, null, null, t, null)),
        ];
        if (patches.Any(p => RecordingValidator.Validate(p, anyTagCase: true).Count > 0))
            throw new ImportRefusedException(ImportReasons.ValueOverLimit);
    }

    private async Task Add(Dictionary<string, ZipArchiveEntry> entries, Item item, IReadOnlyDictionary<Guid, Guid> types, Guid? interrupted, CancellationToken ct)
    {
        var outcome = ImportOutcome.Refused;
        string? problem = null;
        Guid? target = null;
        try
        {
            var recording = Recording(entries, item.Folder) ?? throw new ImportItemException(ImportReasons.Damaged);
            Check(recording);
            var id = await import.TargetId(tenant, recording.Id, ct);
            target = id;
            if (await recordings.Get(tenant, id, ct) is not null)
            {
                outcome = id == interrupted ? ImportOutcome.Added : ImportOutcome.AlreadyThere;
            }
            else
            {
                imports.MayBeLoose(tenant, id);
                Set(j => j with { Adding = id });
                try
                {
                    await artifacts.DeleteAll(tenant, id, ct);
                    foreach (var file in recording.Files) await Write(entries, item.Folder, id, file, ct);
                    outcome = await import.Add(tenant, id, recording, types, ct);
                    if (outcome == ImportOutcome.Refused) problem = ImportReasons.NotAdded;
                }
                finally
                {
                    await imports.RemoveLooseFiles(services, tenant, id, CancellationToken.None);
                }
            }
        }
        catch (ImportItemException e)
        {
            problem = e.Reason;
        }
        catch (DbUpdateException e) when (e.InnerException is PostgresException { SqlState: ['2', '2' or '3', ..] })
        {
            problem = ImportReasons.BadValue;
        }

        if (problem is null && outcome == ImportOutcome.Added) added.Add(target!.Value);
        Set(j => j with
        {
            Adding = null,
            AddedIds = [.. added],
            State = j.State with
            {
                Done = j.State.Done + 1,
                Added = j.State.Added + (problem is null && outcome == ImportOutcome.Added ? 1 : 0),
                AlreadyThere = j.State.AlreadyThere + (problem is null && outcome == ImportOutcome.AlreadyThere ? 1 : 0),
                Problems = problem is null ? j.State.Problems : [.. j.State.Problems, new ImportProblem(item.Folder, problem)],
            },
        });
    }

    private static void Check(ExportedRecording r)
    {
        static bool Plain(string name) => name.IndexOfAny(['/', '\\', '\0']) < 0;
        if (!Plain(r.FileName) || r.Parts.Any(p => !Plain(p.FileName) || p.Number < 1)
            || r.Steps.Any(s => !ExportFormat.Steps.Contains(s.Step) || !ExportFormat.Includes(s.ArtifactName))
            || r.Files.Any(f => !ExportFormat.Includes(f.Name))
            || r.Files.DistinctBy(f => f.Name).Count() != r.Files.Count)
            throw new ImportItemException(ImportReasons.BadValue);
    }

    private async Task Write(Dictionary<string, ZipArchiveEntry> entries, string folder, Guid id, ExportedFile file, CancellationToken ct)
    {
        if (!entries.TryGetValue($"{ExportFormat.ItemsFolder}{folder}/{file.Name}", out var entry)) throw new ImportItemException(ImportReasons.MissingFile);
        await using var content = new Checked(entry.Open(), file, imports.Room);
        if (file.Name != JoinManifest.Name)
        {
            await artifacts.Write(tenant, id, file.Name, content, ct);
            return;
        }

        var copy = new MemoryStream();
        await content.CopyToAsync(copy, ct);
        await artifacts.Write(tenant, id, file.Name, new MemoryStream(await WithTargetIds(copy.ToArray(), ct)), ct);
    }

    private async Task<byte[]> WithTargetIds(byte[] manifest, CancellationToken ct)
    {
        IReadOnlyList<JoinPart> parts;
        try
        {
            parts = JoinManifest.Parse(manifest);
        }
        catch (JsonException)
        {
            throw new ImportItemException(ImportReasons.Damaged);
        }

        var mapped = new List<JoinPart>();
        foreach (var part in parts) mapped.Add(part with { RecordingId = await import.TargetId(tenant, part.RecordingId, ct) });
        return mapped.SequenceEqual(parts) ? manifest : JoinManifest.Serialize(mapped);
    }

    private sealed class Checked(Stream inner, ExportedFile expected, Func<long> room) : Stream
    {
        private readonly IncrementalHash hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        private long size;

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            var read = await inner.ReadAsync(buffer, ct);
            size += read;
            if (read == 0)
            {
                if (size != expected.Size || !string.Equals(Convert.ToHexStringLower(hash.GetCurrentHash()), expected.Sha256, StringComparison.OrdinalIgnoreCase))
                    throw new ImportItemException(ImportReasons.HashMismatch);
                return 0;
            }

            if (size > expected.Size) throw new ImportItemException(ImportReasons.HashMismatch);
            if (room() < read) throw new ImportRefusedException(ImportReasons.DiskFull);
            hash.AppendData(buffer.Span[..read]);
            return read;
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                inner.Dispose();
                hash.Dispose();
            }

            base.Dispose(disposing);
        }
    }
}
