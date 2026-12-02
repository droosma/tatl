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
}

public sealed class StepRecordRow
{
    public Guid RecordingId { get; set; }
    public string Step { get; set; } = "";
    public string Fingerprint { get; set; } = "";
    public string ArtifactName { get; set; } = "";
    public DateTimeOffset CompletedAt { get; set; }
}

public sealed class PostgresStepStore(TatlDbContext db) : IStepStore
{
    public async Task<StepRecord?> Get(Guid recordingId, string step, CancellationToken ct) =>
        await db.StepRecords.AsNoTracking().Where(r => r.RecordingId == recordingId && r.Step == step)
            .Select(r => new StepRecord(r.RecordingId, r.Step, r.Fingerprint, r.ArtifactName, r.CompletedAt)).FirstOrDefaultAsync(ct);

    public Task Put(StepRecord r, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO step_records (recording_id, step, fingerprint, artifact_name, completed_at)
        VALUES ({r.RecordingId}, {r.Step}, {r.Fingerprint}, {r.ArtifactName}, {r.CompletedAt})
        ON CONFLICT (recording_id, step) DO UPDATE
        SET fingerprint = EXCLUDED.fingerprint, artifact_name = EXCLUDED.artifact_name, completed_at = EXCLUDED.completed_at
        """, ct);
}

/// <summary>A job queue with leases. FOR UPDATE SKIP LOCKED makes concurrent workers pick different jobs.</summary>
public sealed class PostgresJobQueue(TatlDbContext db) : IJobQueue
{
    public Task Enqueue(TenantId tenant, Guid recordingId, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO pipeline_jobs (id, provider, user_id, recording_id, status, attempts, enqueued_at)
        VALUES ({Guid.NewGuid()}, {tenant.Provider}, {tenant.UserId}, {recordingId}, 'Pending', 0, now())
        """, ct);

    public async Task<Lease?> Lease(TimeSpan duration, CancellationToken ct)
    {
        var token = Guid.NewGuid();
        var seconds = duration.TotalSeconds;
        var rows = await db.Database.SqlQuery<LeasedRow>($"""
            UPDATE pipeline_jobs SET status = 'Leased', lease_token = {token}, attempts = attempts + 1,
                lease_expires_at = now() + make_interval(secs => {seconds})
            WHERE id = (
                SELECT id FROM pipeline_jobs
                WHERE status = 'Pending' OR (status = 'Leased' AND lease_expires_at < now())
                ORDER BY enqueued_at
                FOR UPDATE SKIP LOCKED
                LIMIT 1)
            RETURNING id, provider, user_id, recording_id
            """).ToListAsync(ct);
        return rows.Count == 0 ? null : new Lease(rows[0].Id, token, new TenantId(rows[0].Provider, rows[0].UserId), rows[0].RecordingId);
    }

    public Task Complete(Lease lease, CancellationToken ct) => Finish(lease, "Done", null, ct);

    public Task Fail(Lease lease, string reason, CancellationToken ct) => Finish(lease, "Failed", reason, ct);

    private Task Finish(Lease lease, string status, string? reason, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        UPDATE pipeline_jobs SET status = {status}, failure_reason = {reason}, lease_token = NULL, lease_expires_at = NULL
        WHERE id = {lease.JobId} AND lease_token = {lease.Token}
        """, ct);

    private sealed record LeasedRow(Guid Id, string Provider, string UserId, Guid RecordingId);
}
