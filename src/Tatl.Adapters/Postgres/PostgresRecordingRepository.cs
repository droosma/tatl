using Microsoft.EntityFrameworkCore;
using Tatl.Core;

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

    public static RecordingRow From(Recording r) => new()
    {
        Id = r.Id, Provider = r.Tenant.Provider, UserId = r.Tenant.UserId, FileName = r.FileName, ContentType = r.ContentType,
        SizeBytes = r.SizeBytes, UploadedAt = r.UploadedAt.ToUniversalTime(), RecordedAt = r.RecordedAt?.ToUniversalTime(), Title = r.Title,
        Attendees = [.. r.Attendees], Tags = [.. r.Tags], Locales = r.Locales, State = r.State.ToString(), FailureReason = r.FailureReason, FailureDetail = r.FailureDetail,
    };

    public Recording ToRecording() => new(Id, new TenantId(Provider, UserId), FileName, ContentType, SizeBytes, UploadedAt,
        RecordedAt, Title, Attendees, Tags, Locales, Enum.Parse<RecordingState>(State), FailureReason, FailureDetail);
}

public sealed class PostgresRecordingRepository(TatlDbContext db) : IRecordingRepository
{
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

    public async Task Update(Recording recording, CancellationToken ct)
    {
        var row = await db.Recordings.FirstOrDefaultAsync(
            r => r.Id == recording.Id && r.Provider == recording.Tenant.Provider && r.UserId == recording.Tenant.UserId, ct)
            ?? throw new KeyNotFoundException($"Recording {recording.Id} not found for this tenant.");
        db.Entry(row).CurrentValues.SetValues(RecordingRow.From(recording));
        row.Attendees = [.. recording.Attendees];
        row.Tags = [.. recording.Tags];
        await db.SaveChangesAsync(ct);
    }

    public async Task QueueUploaded(Recording recording, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await Update(recording with { State = RecordingState.Queued, FailureReason = null, FailureDetail = null }, ct);
        await PostgresJobQueue.Insert(db, recording.Tenant, recording.Id, ct);
        await tx.CommitAsync(ct);
    }

    public async Task<bool> TryMarkQueuedForRetry(TenantId tenant, Guid id, CancellationToken ct)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // The row lock makes concurrent retries take turns, so the second one sees the job the first one made.
        await db.Database.ExecuteSqlAsync($"SELECT 1 FROM recordings WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId} FOR UPDATE", ct);
        var changed = await db.Database.ExecuteSqlAsync($"""
            UPDATE recordings SET state = 'Queued', failure_reason = NULL, failure_detail = NULL
            WHERE id = {id} AND provider = {tenant.Provider} AND user_id = {tenant.UserId}
              AND (state = 'Failed' OR (state IN ('Uploaded', 'Queued', 'Converting', 'Transcribing')
                AND NOT EXISTS (SELECT 1 FROM pipeline_jobs j WHERE j.recording_id = recordings.id
                    AND (j.status = 'Pending' OR (j.status = 'Leased' AND j.lease_expires_at > now())))))
            """, ct);
        if (changed == 0) return false;
        // A Leased row left here has an expired lease: hand it back with fresh attempts instead of adding a second job.
        await db.Database.ExecuteSqlAsync($"UPDATE pipeline_jobs SET status = 'Pending', attempts = 0, lease_token = NULL, lease_expires_at = NULL WHERE recording_id = {id} AND status = 'Leased'", ct);
        await PostgresJobQueue.Insert(db, tenant, id, ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
