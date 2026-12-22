using Microsoft.EntityFrameworkCore;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Adapters.Postgres;

/// <summary>The row of the recordings table. The tenant is two columns: provider and user_id.</summary>
public sealed class RecordingRow
{
    public Guid Id { get; set; }
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string FileName { get; set; } = "";
    public string ContentType { get; set; } = "";
    public long SizeBytes { get; set; }
    public DateTimeOffset UploadedAt { get; set; }
    public DateTimeOffset? RecordedAt { get; set; }
    public string Title { get; set; } = "";
    public List<string> Attendees { get; set; } = [];
    public List<string> Tags { get; set; } = [];
    public string Locales { get; set; } = "";
    public string State { get; set; } = "";
    public string? FailureReason { get; set; }
    public double? FailureDetail { get; set; }
    public bool DetailsConfirmed { get; set; } = true;
    public Guid? TypeId { get; set; } // no foreign key: a deleted type leaves the id
    public DateTimeOffset StateChangedAt { get; set; }
    public DateTimeOffset? ProcessedAt { get; set; }

    public static RecordingRow From(Recording r) => new()
    {
        Id = r.Id, Provider = r.Tenant.Provider, UserId = r.Tenant.UserId, FileName = r.FileName, ContentType = r.ContentType,
        SizeBytes = r.SizeBytes, UploadedAt = r.UploadedAt.ToUniversalTime(), RecordedAt = r.RecordedAt?.ToUniversalTime(), Title = r.Title,
        Attendees = [.. r.Attendees], Tags = [.. r.Tags], Locales = r.Locales, State = r.State.ToString(), FailureReason = r.FailureReason, FailureDetail = r.FailureDetail, DetailsConfirmed = r.DetailsConfirmed, TypeId = r.TypeId, ProcessedAt = r.ProcessedAt,
        StateChangedAt = r.UploadedAt.ToUniversalTime(),
    };

    public Recording ToRecording() => new(Id, new TenantId(Provider, UserId), FileName, ContentType, SizeBytes, UploadedAt,
        RecordedAt, Title, Attendees, Tags, Locales, Enum.Parse<RecordingState>(State), FailureReason, FailureDetail, DetailsConfirmed, TypeId, ProcessedAt);
}

/// <summary>One part of a recording. A recording with no rows has a single file.</summary>
public sealed class RecordingPartRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public Guid RecordingId { get; set; }
    public int Number { get; set; }
    public int Position { get; set; }
    public string FileName { get; set; } = "";
    public string ContentType { get; set; } = "";
    public long SizeBytes { get; set; }
    public bool Uploaded { get; set; }
}

public sealed class PostgresRecordingRepository(TatlDbContext db, TimeProvider? clock = null) : IRecordingRepository
{
    private readonly TimeProvider time = clock ?? TimeProvider.System;

    private sealed record Left(string State, DateTimeOffset StateChangedAt, DateTimeOffset UploadedAt, Guid? TypeId);

    public async Task Add(Recording recording, CancellationToken ct)
    {
        db.Recordings.Add(RecordingRow.From(recording));
        await db.SaveChangesAsync(ct);
    }

    public async Task<Recording?> Get(TenantId tenant, Guid id, CancellationToken ct) =>
        (await db.Recordings.AsNoTracking()
            .FirstOrDefaultAsync(r => r.Id == id && r.Provider == tenant.Provider && r.UserId == tenant.UserId, ct))?.ToRecording();

    public async Task<IReadOnlyList<Recording>> List(TenantId tenant, CancellationToken ct) =>
        (await db.Recordings.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId)
            .OrderByDescending(r => r.UploadedAt).ToListAsync(ct)).Select(r => r.ToRecording()).ToList();

    public async Task<IReadOnlyList<(TenantId Tenant, Guid Id, RecordingState State)>> ListStates(IReadOnlyCollection<TenantId> tenants, CancellationToken ct)
    {
        var providers = tenants.Select(t => t.Provider).Distinct().ToList();
        var users = tenants.Select(t => t.UserId).Distinct().ToList();
        var rows = await db.Recordings.AsNoTracking().Where(r => providers.Contains(r.Provider) && users.Contains(r.UserId))
            .Select(r => new { r.Provider, r.UserId, r.Id, r.State }).ToListAsync(ct);
        return rows.Select(r => (new TenantId(r.Provider, r.UserId), r.Id, Enum.Parse<RecordingState>(r.State)))
            .Where(r => tenants.Contains(r.Item1)).ToList();
    }

    public async Task<bool> UpdateMetadata(TenantId tenant, Guid id, RecordingPatch patch, CancellationToken ct)
    {
        var row = db.Recordings.Where(r => r.Id == id && r.Provider == tenant.Provider && r.UserId == tenant.UserId);
        // An empty patch has nothing to SET, so only check that the recording exists.
        if (!patch.ClearRecordedAt && patch.RecordedAt is null && patch.Title is null && patch.Attendees is null && patch.Tags is null && patch.Locales is null
            && !patch.ClearTypeId && patch.TypeId is null && patch.Processed is null)
            return await row.AnyAsync(ct);
        return await row.ExecuteUpdateAsync(s =>
        {
            if (patch.ClearRecordedAt) s.SetProperty(r => r.RecordedAt, (DateTimeOffset?)null);
            else if (patch.RecordedAt is { } at) s.SetProperty(r => r.RecordedAt, (DateTimeOffset?)at.ToUniversalTime());
            if (patch.Title is { } title) s.SetProperty(r => r.Title, title);
            if (patch.Attendees is { } attendees) s.SetProperty(r => r.Attendees, [.. attendees]);
            if (patch.Tags is { } tags) s.SetProperty(r => r.Tags, [.. tags]);
            if (patch.Locales is { } locales) s.SetProperty(r => r.Locales, locales);
            if (patch.ClearTypeId) s.SetProperty(r => r.TypeId, (Guid?)null);
            else if (patch.TypeId is { } typeId) s.SetProperty(r => r.TypeId, (Guid?)typeId);
            if (patch.Processed is { } processed) s.SetProperty(r => r.ProcessedAt, processed ? (DateTimeOffset?)time.GetUtcNow() : null);
        }, ct) > 0;
    }

    public async Task<bool> SetState(Guid id, RecordingState state, string? reason, double? detail, RecordingState? expected, CancellationToken ct)
    {
        var name = state.ToString();
        var expectedName = expected?.ToString();
        var now = time.GetUtcNow();
        // The CTE locks the row and returns the state it had before this update.
        var left = await db.Database.SqlQuery<Left>($"""
            WITH old AS (SELECT id, state, state_changed_at, uploaded_at, type_id FROM recordings
                         WHERE id = {id} AND ({expectedName}::text IS NULL OR state = {expectedName}) FOR UPDATE)
            UPDATE recordings r SET state = {name}, failure_reason = {reason}, failure_detail = {detail}, state_changed_at = {now},
                   processed_at = CASE WHEN {name} = 'Done' THEN NULL ELSE r.processed_at END
            FROM old WHERE r.id = old.id
            RETURNING old.state AS state, old.state_changed_at AS state_changed_at, old.uploaded_at AS uploaded_at, old.type_id AS type_id
            """).ToListAsync(ct);
        if (left.Count == 0) return false;
        UsageMetrics.StateLeft(left[0].State, left[0].StateChangedAt, now);
        if (state == RecordingState.Done)
            UsageMetrics.Done(left[0].UploadedAt, now, left[0].TypeId is { } typeId
                && await db.OutputTypes.AnyAsync(t => t.Id == typeId && t.Name.ToLower() == "meeting", ct));
        return true;
    }

    public async Task QueueUploaded(Recording recording, CancellationToken ct)
    {
        if (await HasUnfinishedPart(recording.Id, ct)) return;
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await SetState(recording.Id, RecordingState.Queued, null, null, null, ct);
        await PostgresJobQueue.Insert(db, recording.Tenant, recording.Id, ct);
        await tx.CommitAsync(ct);
    }

    public async Task<bool> TryMarkQueuedForRetry(TenantId tenant, Guid id, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // The row lock makes concurrent retries take turns, so the second one sees the job the first one made.
        var before = (await db.Database.SqlQuery<Left>($"SELECT state, state_changed_at, uploaded_at, type_id FROM recordings WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId} FOR UPDATE").ToListAsync(ct)).FirstOrDefault();
        var now = time.GetUtcNow();
        var changed = await db.Database.ExecuteSqlAsync($"""
            UPDATE recordings SET state = 'Queued', failure_reason = NULL, failure_detail = NULL, state_changed_at = {now}
            WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId}
              AND NOT EXISTS (SELECT 1 FROM recording_parts p WHERE p.recording_id = recordings.id AND NOT p.uploaded)
              AND (state IN ('Failed', 'BlockedAuth', 'BlockedQuota') OR (state IN ('Uploaded', 'Queued', 'AwaitingDetails', 'AwaitingType', 'Converting', 'Transcribing', 'Correcting', 'Writing', 'AwaitingAnswers', 'AwaitingSpeakers', 'Finalizing', 'Done')
                AND NOT EXISTS (SELECT 1 FROM pipeline_jobs j WHERE j.recording_id = recordings.id
                    AND (j.status = 'Pending' OR (j.status = 'Leased' AND j.lease_expires_at > now())))))
            """, ct);
        if (changed == 0) return false;
        if (before is not null) UsageMetrics.StateLeft(before.State, before.StateChangedAt, now);
        // A Leased row left here has an expired lease: hand it back with fresh attempts instead of adding a second job.
        await db.Database.ExecuteSqlAsync($"UPDATE pipeline_jobs SET status = 'Pending', attempts = 0, lease_token = NULL, lease_expires_at = NULL WHERE recording_id = {id} AND status = 'Leased'", ct);
        // A BlockedQuota recording waits on a deferred job: let it run now instead of adding a second job.
        await db.Database.ExecuteSqlAsync($"UPDATE pipeline_jobs SET not_before = NULL WHERE recording_id = {id} AND status = 'Pending'", ct);
        await PostgresJobQueue.Insert(db, tenant, id, ct);
        await tx.CommitAsync(ct);
        return true;
    }

    public async Task<bool?> ConfirmDetails(TenantId tenant, Guid id, CancellationToken ct)
    {
        var changed = await db.Recordings.Where(r => r.Id == id && r.Provider == tenant.Provider && r.UserId == tenant.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.DetailsConfirmed, true), ct);
        if (changed == 0) return null;
        // False (not queued) when the state is not AwaitingDetails; the job then reads the flag when it gets there.
        return await db.Recordings.AnyAsync(r => r.Id == id && r.State == nameof(RecordingState.AwaitingDetails), ct)
            && await TryMarkQueuedForRetry(tenant, id, ct);
    }

    public async Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct)
    {
        var stale = await db.Recordings.Where(r => r.State == nameof(RecordingState.AwaitingDetails) && r.UploadedAt < before.ToUniversalTime())
            .Select(r => new { r.Id, r.Provider, r.UserId }).ToListAsync(ct);
        var count = 0;
        foreach (var r in stale)
            if (await ConfirmDetails(new TenantId(r.Provider, r.UserId), r.Id, ct) == true) count++;
        return count;
    }

    public async Task<int> RequeueForCorrection(TenantId tenant, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var ids = await db.Database.SqlQuery<Guid>($"""
            UPDATE recordings SET state = 'Queued', failure_reason = NULL, failure_detail = NULL, state_changed_at = {time.GetUtcNow()}
            WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId}
              AND (state = 'BlockedAuth' OR (state = 'Done'
                AND NOT EXISTS (SELECT 1 FROM step_settings c WHERE c.provider = recordings.provider AND c.user_id = recordings.user_id
                    AND c.step = {PipelineSteps.Correct} AND NOT c.enabled)
                AND NOT EXISTS (
                SELECT 1 FROM step_records s WHERE s.provider = recordings.provider AND s.user_id = recordings.user_id
                    AND s.recording_id = recordings.id AND s.step = {PipelineSteps.Correct})))
            RETURNING id AS "Value"
            """).ToListAsync(ct);
        foreach (var id in ids) await PostgresJobQueue.Insert(db, tenant, id, ct);
        await tx.CommitAsync(ct);
        return ids.Count;
    }

    private sealed record SuggestionRow(string Kind, string Value, int Count, DateTimeOffset LastUsedAt);

    public async Task<Suggestions> Suggestions(TenantId tenant, CancellationToken ct)
    {
        var rows = await db.Database.SqlQuery<SuggestionRow>($"""
            SELECT 'tag' AS kind, v AS value, count(DISTINCT r.id)::int AS count, max(r.uploaded_at) AS last_used_at
            FROM recordings r, unnest(r.tags) AS v WHERE r.provider = {tenant.Provider} AND r.user_id = {tenant.UserId} GROUP BY v
            UNION ALL
            SELECT 'attendee', v, count(DISTINCT r.id)::int, max(r.uploaded_at)
            FROM recordings r, unnest(r.attendees) AS v WHERE r.provider = {tenant.Provider} AND r.user_id = {tenant.UserId} GROUP BY v
            """).ToListAsync(ct);
        Suggestion S(SuggestionRow r) => new(r.Value, r.Count, r.LastUsedAt);
        return Core.Suggestions.Build(rows.Where(r => r.Kind == "tag").Select(S), rows.Where(r => r.Kind == "attendee").Select(S));
    }

    public Task<int> RenameLabel(TenantId tenant, LabelKind kind, string from, string to, CancellationToken ct) => Change(tenant, kind, from, to, ct);

    public Task<int> DeleteLabel(TenantId tenant, LabelKind kind, string value, CancellationToken ct) => Change(tenant, kind, value, null, ct);

    private async Task<int> Change(TenantId tenant, LabelKind kind, string from, string? to, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Row locks stop a concurrent edit of one recording from being lost. The match itself runs in C# (shared with the fakes).
        var rows = await db.Recordings.FromSql($"SELECT * FROM recordings WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId} FOR UPDATE").ToListAsync(ct);
        var changed = 0;
        foreach (var row in rows)
        {
            var current = kind == LabelKind.Attendee ? row.Attendees : row.Tags;
            if (Labels.Replace(current, kind, from, to) is not { } next) continue;
            if (kind == LabelKind.Attendee) row.Attendees = [.. next]; else row.Tags = [.. next];
            changed++;
        }
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return changed;
    }

    private static readonly string[] PartStates = [nameof(RecordingState.Uploaded), nameof(RecordingState.AwaitingDetails)];

    private Task<bool> HasUnfinishedPart(Guid id, CancellationToken ct) => db.RecordingParts.AnyAsync(p => p.RecordingId == id && !p.Uploaded, ct);

    private static RecordingPart ToPart(RecordingPartRow r) => new(r.Position, r.FileName, r.ContentType, r.SizeBytes, r.Number, r.Uploaded);

    public async Task<PartOutcome> AddPart(TenantId tenant, Guid id, int number, string fileName, string contentType, long sizeBytes, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // The row lock makes a part change and a queueing call take turns.
        var state = await db.Database.SqlQuery<string>($"SELECT state AS \"Value\" FROM recordings WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId} FOR UPDATE").SingleOrDefaultAsync(ct);
        if (state is null) return PartOutcome.NotFound;
        if (!PartStates.Contains(state)) return PartOutcome.WrongState;
        var parts = await db.RecordingParts.Where(p => p.RecordingId == id).ToListAsync(ct);
        if (parts.Any(p => p.Number == number)) return PartOutcome.Duplicate;
        if (parts.Count == 0)
        {
            var r = await db.Recordings.AsNoTracking().FirstAsync(x => x.Id == id, ct);
            var first = new RecordingPartRow { Provider = tenant.Provider, UserId = tenant.UserId, RecordingId = id, Number = 1, Position = 1, FileName = r.FileName, ContentType = r.ContentType, SizeBytes = r.SizeBytes, Uploaded = true };
            db.RecordingParts.Add(first);
            parts.Add(first);
        }

        db.RecordingParts.Add(new RecordingPartRow { Provider = tenant.Provider, UserId = tenant.UserId, RecordingId = id, Number = number, Position = parts.Max(p => p.Position) + 1, FileName = fileName, ContentType = contentType, SizeBytes = sizeBytes });
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return PartOutcome.Ok;
    }

    public async Task CompletePart(TenantId tenant, Guid id, int number, CancellationToken ct) =>
        await db.RecordingParts.Where(p => p.RecordingId == id && p.Provider == tenant.Provider && p.UserId == tenant.UserId && p.Number == number)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.Uploaded, true), ct);

    public async Task<PartOutcome> SetPartOrder(TenantId tenant, Guid id, IReadOnlyList<int> numbers, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var state = await db.Database.SqlQuery<string>($"SELECT state AS \"Value\" FROM recordings WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId} FOR UPDATE").SingleOrDefaultAsync(ct);
        if (state is null) return PartOutcome.NotFound;
        if (!PartStates.Contains(state)) return PartOutcome.WrongState;
        // CompletePart updates past the change tracker, so a tracked row can still say "not uploaded" and be dropped.
        db.ChangeTracker.Clear();
        var parts = await db.RecordingParts.Where(p => p.RecordingId == id).ToListAsync(ct);
        if (parts.Count == 0) return numbers is [1] ? PartOutcome.Ok : PartOutcome.Mismatch;
        if (numbers.Distinct().Count() != numbers.Count || numbers.Except(parts.Select(p => p.Number)).Any() || parts.Any(p => p.Uploaded && !numbers.Contains(p.Number))) return PartOutcome.Mismatch;
        db.RecordingParts.RemoveRange(parts.Where(p => !numbers.Contains(p.Number)));
        foreach (var p in parts) p.Position = numbers.ToList().IndexOf(p.Number) + 1;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return PartOutcome.Ok;
    }

    public async Task<IReadOnlyList<RecordingPart>> Parts(TenantId tenant, Guid id, CancellationToken ct) =>
        (await db.RecordingParts.AsNoTracking().Where(p => p.RecordingId == id && p.Provider == tenant.Provider && p.UserId == tenant.UserId)
            .OrderBy(p => p.Position).ToListAsync(ct)).Select(ToPart).ToList();

    public async Task<bool> Delete(TenantId tenant, Guid id, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var found = await db.Database.ExecuteSqlAsync($"DELETE FROM recordings WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId}", ct);
        if (found == 0) return false;
        await db.Database.ExecuteSqlAsync($"DELETE FROM step_records WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId} AND recording_id = {id}", ct);
        await db.Database.ExecuteSqlAsync($"DELETE FROM recording_parts WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId} AND recording_id = {id}", ct);
        await db.Database.ExecuteSqlAsync($"DELETE FROM pipeline_jobs WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId} AND recording_id = {id}", ct);
        await db.Database.ExecuteSqlAsync($"DELETE FROM side_requests WHERE provider = {tenant.Provider} AND user_id = {tenant.UserId} AND recording_id = {id}", ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
