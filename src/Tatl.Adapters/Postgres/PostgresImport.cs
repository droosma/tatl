using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

public sealed class PostgresImport(TatlDbContext db, TimeProvider? clock = null) : IImportStore
{
    private readonly TimeProvider time = clock ?? TimeProvider.System;

    public async Task<Guid> TargetId(TenantId tenant, Guid source, CancellationToken ct)
    {
        var derived = DerivedId(tenant, source);
        var taken = await db.Recordings.AsNoTracking().Where(r => r.Id == source || r.Id == derived)
            .Select(r => new { r.Id, r.Provider, r.UserId }).ToListAsync(ct);
        var mine = taken.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).Select(r => r.Id).ToList();
        // My source id, then my derived id, then a free source id: another owner can delete theirs after my first import.
        if (mine.Contains(source)) return source;
        if (mine.Contains(derived)) return derived;
        return taken.Any(r => r.Id == source) ? derived : source;
    }

    public async Task<IReadOnlyDictionary<Guid, Guid>> AddTypes(TenantId tenant, IReadOnlyList<ExportedType> types, TypeSeed seed, CancellationToken ct)
    {
        var repository = new PostgresOutputTypeRepository(db);
        var ids = new Dictionary<Guid, Guid>();
        foreach (var type in types)
        {
            if (OutputTypeValidator.Validate(type.Name, type.Instructions, type.StatusLine).Count > 0) continue;
            var number = 0;
            while (true)
            {
                var name = ImportedName(type.Name.Trim(), number);
                var there = await Named(tenant, name, ct);
                if (there?.Name == seed.Name && !ids.ContainsValue(there.Id))
                {
                    if (await ReplaceUnusedSeed(tenant, there.Id, seed, name, type, ct))
                    {
                        ids[type.Id] = there.Id;
                        break;
                    }

                    there = await Named(tenant, name, ct);
                }

                if (there is not null)
                {
                    if (there.Instructions != type.Instructions)
                    {
                        number++;
                        continue;
                    }

                    ids[type.Id] = there.Id;
                    break;
                }

                try
                {
                    ids[type.Id] = (await repository.Add(tenant, name, type.Instructions, ct, type.StatusLine)).Id;
                    break;
                }
                catch (DuplicateNameException)
                {
                }
            }
        }

        return ids;
    }

    // The unique index compares lower(name), so the database does the same comparison here.
    private Task<OutputTypeRow?> Named(TenantId tenant, string name, CancellationToken ct) =>
        db.OutputTypes
            .FromSql($"SELECT * FROM output_types WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId} AND lower(name) = lower({name})")
            .AsNoTracking().FirstOrDefaultAsync(ct);

    private async Task<bool> ReplaceUnusedSeed(TenantId tenant, Guid id, TypeSeed seed, string name, ExportedType type, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // A recording that starts to use the type is not visible before its commit. The lock waits for that commit and holds off the next one.
        await db.Database.ExecuteSqlRawAsync("LOCK TABLE recordings IN SHARE MODE", ct);
        var now = time.GetUtcNow();
        var replaced = await db.OutputTypes
            .Where(t => t.Provider == tenant.Provider && t.UserId == tenant.UserId && t.Id == id
                && t.Name == seed.Name && t.Instructions == seed.Instructions && t.StatusLine == seed.StatusLine
                && !db.Recordings.Any(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.TypeId == id))
            .ExecuteUpdateAsync(s => s.SetProperty(t => t.Name, name).SetProperty(t => t.Instructions, type.Instructions)
                .SetProperty(t => t.StatusLine, type.StatusLine).SetProperty(t => t.UpdatedAt, now), ct);
        await tx.CommitAsync(ct);
        return replaced > 0;
    }

    public async Task<int> AddStepSettings(TenantId tenant, IReadOnlyList<StepSetting> settings, CancellationToken ct)
    {
        var added = 0;
        foreach (var setting in settings)
        {
            try
            {
                PipelineStepCatalog.Validate(setting);
            }
            catch (ArgumentException)
            {
                continue;
            }

            added += await db.Database.ExecuteSqlAsync(
                $"INSERT INTO step_settings (provider, user_id, step, enabled, model) VALUES ({tenant.Provider}, {tenant.UserId}, {setting.Step}, {setting.Enabled}, {setting.Model}) ON CONFLICT DO NOTHING", ct);
        }

        return added;
    }

    public async Task<ImportOutcome> Add(TenantId tenant, Guid id, ExportedRecording recording, IReadOnlyDictionary<Guid, Guid> types, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Two imports of one recording take turns, so the second one sees the row of the first one.
        await db.Database.ExecuteSqlAsync($"SELECT pg_advisory_xact_lock(hashtextextended({id.ToString()}, 0))", ct);
        var owner = await db.Recordings.AsNoTracking().Where(r => r.Id == id).Select(r => new { r.Provider, r.UserId }).FirstOrDefaultAsync(ct);
        if (owner is not null)
            return owner.Provider == tenant.Provider && owner.UserId == tenant.UserId ? ImportOutcome.AlreadyThere : ImportOutcome.Refused;
        if (recording.Parts.DistinctBy(p => p.Number).Count() != recording.Parts.Count
            || recording.Steps.DistinctBy(s => s.Step).Count() != recording.Steps.Count)
            return ImportOutcome.Refused;

        var rests = Rests(recording.State);
        // An unfinished part has no file to convert, so no job: the same rule as QueueUploaded.
        var queue = !rests && recording.Parts.All(p => p.Uploaded);
        var state = rests ? recording.State : queue ? RecordingState.Queued : RecordingState.Uploaded;
        var row = RecordingRow.From(new Recording(id, tenant, recording.FileName, recording.ContentType, recording.SizeBytes,
            recording.UploadedAt, recording.RecordedAt, recording.Title, recording.Attendees, recording.Tags, recording.Locales, state,
            rests ? recording.FailureReason : null, rests ? recording.FailureDetail : null, recording.DetailsConfirmed,
            recording.TypeId is { } type ? types.GetValueOrDefault(type, type) : null, recording.ProcessedAt?.ToUniversalTime()));
        row.StateChangedAt = time.GetUtcNow();
        try
        {
            db.Recordings.Add(row);
            db.RecordingParts.AddRange(recording.Parts.Select(p => new RecordingPartRow
            {
                Provider = tenant.Provider, UserId = tenant.UserId, RecordingId = id, Number = p.Number, Position = p.Order,
                FileName = p.FileName, ContentType = p.ContentType, SizeBytes = p.SizeBytes, Uploaded = p.Uploaded,
            }));
            db.StepRecords.AddRange(recording.Steps.Select(s => new StepRecordRow
            {
                Provider = tenant.Provider, UserId = tenant.UserId, RecordingId = id, Step = s.Step,
                Fingerprint = s.Fingerprint, ArtifactName = s.ArtifactName, CompletedAt = s.CompletedAt.ToUniversalTime(),
            }));
            await db.SaveChangesAsync(ct);
            if (queue) await PostgresJobQueue.Insert(db, tenant, id, ct);
            await tx.CommitAsync(ct);
        }
        finally
        {
            // Rows of a failed add must not be saved with the next recording.
            db.ChangeTracker.Clear();
        }

        return ImportOutcome.Added;
    }

    public async Task Join(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct)
    {
        var ids = partIds.Append(joinedId).Distinct().ToList();
        if (ids.Count != partIds.Count + 1) return;
        if (await db.Recordings.CountAsync(r => ids.Contains(r.Id) && r.Provider == tenant.Provider && r.UserId == tenant.UserId, ct) != ids.Count) return;
        if (await db.RecordingJoins.AnyAsync(j => partIds.Contains(j.PartId), ct)) return;
        try
        {
            await new PostgresRecordingJoins(db).Add(tenant, joinedId, partIds, ct);
        }
        catch (InvalidOperationException e) when (e.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
        }
    }

    private static bool Rests(RecordingState state) => state is RecordingState.Done or RecordingState.Failed or RecordingState.BlockedAuth
        or RecordingState.AwaitingDetails or RecordingState.AwaitingType or RecordingState.AwaitingSpeakers or RecordingState.AwaitingAnswers;

    private static Guid DerivedId(TenantId tenant, Guid source) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes($"tatl-import\n{tenant.Provider}\n{tenant.UserId}\n{source:N}")).AsSpan(0, 16));

    private static string ImportedName(string name, int number)
    {
        if (number == 0) return name;
        var suffix = number == 1 ? " (imported)" : $" (imported {number})";
        var length = Math.Min(name.Length, OutputTypeValidator.MaxName - suffix.Length);
        if (char.IsHighSurrogate(name[length - 1])) length--;
        return name[..length].TrimEnd() + suffix;
    }
}
