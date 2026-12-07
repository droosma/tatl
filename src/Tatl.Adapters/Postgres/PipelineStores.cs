using Microsoft.EntityFrameworkCore;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Adapters.Postgres;

public sealed class PipelineJobRow
{
    public Guid Id { get; set; }
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public Guid RecordingId { get; set; }
    public string Status { get; set; } = "Pending"; // Pending, Leased, Done, Failed
    public Guid? LeaseToken { get; set; }
    public DateTimeOffset? LeaseExpiresAt { get; set; }
    public int Attempts { get; set; }
    public string? FailureReason { get; set; }
    public DateTimeOffset EnqueuedAt { get; set; }
    public DateTimeOffset? NotBefore { get; set; }
}

public sealed class StepRecordRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public Guid RecordingId { get; set; }
    public string Step { get; set; } = "";
    public string Fingerprint { get; set; } = "";
    public string ArtifactName { get; set; } = "";
    public DateTimeOffset CompletedAt { get; set; }
}

public sealed class PostgresStepStore(TatlDbContext db) : IStepStore
{
    public async Task<StepRecord?> Get(TenantId tenant, Guid recordingId, string step, CancellationToken ct) =>
        await db.StepRecords.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.RecordingId == recordingId && r.Step == step)
            .Select(r => new StepRecord(r.RecordingId, r.Step, r.Fingerprint, r.ArtifactName, r.CompletedAt)).FirstOrDefaultAsync(ct);

    public Task Put(TenantId tenant, StepRecord r, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO step_records (provider, user_id, recording_id, step, fingerprint, artifact_name, completed_at)
        SELECT {tenant.Provider}, {tenant.UserId}, {r.RecordingId}, {r.Step}, {r.Fingerprint}, {r.ArtifactName}, {r.CompletedAt}
        WHERE EXISTS (SELECT 1 FROM recordings WHERE id = {r.RecordingId}) -- a step that ends after a delete writes no row
        ON CONFLICT (provider, user_id, recording_id, step) DO UPDATE
        SET fingerprint = EXCLUDED.fingerprint, artifact_name = EXCLUDED.artifact_name, completed_at = EXCLUDED.completed_at
        """, ct);
}

/// <summary>A job queue with leases. FOR UPDATE SKIP LOCKED makes concurrent workers pick different jobs.</summary>
public sealed class PostgresJobQueue(TatlDbContext db) : IJobQueue
{
    public const int MaxAttempts = 3;

    /// <summary>The partial unique index on live jobs makes a second insert a no-op.</summary>
    public async Task<bool> Enqueue(TenantId tenant, Guid recordingId, CancellationToken ct) => await Insert(db, tenant, recordingId, ct) > 0;

    internal static Task<int> Insert(TatlDbContext db, TenantId tenant, Guid recordingId, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO pipeline_jobs (id, provider, user_id, recording_id, status, attempts, enqueued_at)
        VALUES ({Guid.NewGuid()}, {tenant.Provider}, {tenant.UserId}, {recordingId}, 'Pending', 0, now())
        ON CONFLICT (recording_id) WHERE status IN ('Pending', 'Leased') DO NOTHING
        """, ct);

    public async Task<Lease?> Lease(TimeSpan duration, CancellationToken ct)
    {
        var token = Guid.NewGuid();
        var seconds = duration.TotalSeconds;
        // A job whose lease expired after the last attempt fails for good, and so does its recording.
        await db.Database.ExecuteSqlAsync($"""
            WITH dead AS (
                UPDATE pipeline_jobs SET status = 'Failed', failure_reason = 'internal', lease_token = NULL, lease_expires_at = NULL
                WHERE status = 'Leased' AND lease_expires_at < now() AND attempts >= {MaxAttempts}
                RETURNING provider, user_id, recording_id)
            UPDATE recordings r SET state = 'Failed', failure_reason = 'internal', state_changed_at = now()
            FROM dead d WHERE r.id = d.recording_id AND r.provider = d.provider AND r.user_id = d.user_id
            """, ct);
        var rows = await db.Database.SqlQuery<LeasedRow>($"""
            WITH picked AS (
                SELECT id, status AS previous FROM pipeline_jobs
                WHERE (status = 'Pending' AND (not_before IS NULL OR not_before <= now())) OR (status = 'Leased' AND lease_expires_at < now())
                ORDER BY enqueued_at
                FOR UPDATE SKIP LOCKED
                LIMIT 1)
            UPDATE pipeline_jobs j SET status = 'Leased', lease_token = {token}, attempts = j.attempts + 1,
                lease_expires_at = now() + make_interval(secs => {seconds})
            FROM picked WHERE j.id = picked.id
            RETURNING j.id, j.provider, j.user_id, j.recording_id, picked.previous = 'Leased' AS expired
            """).ToListAsync(ct);
        if (rows.Count == 0) return null;
        if (rows[0].Expired) PipelineMetrics.LeaseExpired.Add(1);
        return new Lease(rows[0].Id, token, new TenantId(rows[0].Provider, rows[0].UserId), rows[0].RecordingId);
    }

    public Task Renew(Lease lease, TimeSpan duration, CancellationToken ct)
    {
        var seconds = duration.TotalSeconds;
        return db.Database.ExecuteSqlAsync($"""
            UPDATE pipeline_jobs SET lease_expires_at = now() + make_interval(secs => {seconds})
            WHERE id = {lease.JobId} AND lease_token = {lease.Token} AND status = 'Leased'
            """, ct);
    }

    public Task Release(Lease lease, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        UPDATE pipeline_jobs SET status = 'Pending', lease_token = NULL, lease_expires_at = NULL, attempts = GREATEST(attempts - 1, 0)
        WHERE id = {lease.JobId} AND lease_token = {lease.Token} AND status = 'Leased'
        """, ct);

    public Task Defer(Lease lease, DateTimeOffset notBefore, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        UPDATE pipeline_jobs SET status = 'Pending', not_before = {notBefore.ToUniversalTime()}, lease_token = NULL, lease_expires_at = NULL, attempts = GREATEST(attempts - 1, 0)
        WHERE id = {lease.JobId} AND lease_token = {lease.Token} AND status = 'Leased'
        """, ct);

    public Task Complete(Lease lease, CancellationToken ct) => Finish(lease, "Done", null, ct);

    public Task Fail(Lease lease, string reason, CancellationToken ct) => Finish(lease, "Failed", reason, ct);

    private async Task Finish(Lease lease, string status, string? reason, CancellationToken ct)
    {
        var attempts = await db.Database.SqlQuery<int>($"""
            UPDATE pipeline_jobs SET status = {status}, failure_reason = {reason}, lease_token = NULL, lease_expires_at = NULL
            WHERE id = {lease.JobId} AND lease_token = {lease.Token}
            RETURNING attempts AS "Value"
            """).ToListAsync(ct);
        if (attempts.Count > 0) PipelineMetrics.JobAttempts.Record(attempts[0], new KeyValuePair<string, object?>("status", status));
    }

    private sealed record LeasedRow(Guid Id, string Provider, string UserId, Guid RecordingId, bool Expired);
}
