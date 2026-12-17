using Microsoft.EntityFrameworkCore;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Adapters.Postgres;

public sealed class SideRequestRow
{
    public Guid Id { get; set; }
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public Guid RecordingId { get; set; }
    public string Kind { get; set; } = "";
    public string Key { get; set; } = "";
    public string Status { get; set; } = "Pending"; // Pending, Leased, Done, Failed
    public string? Reason { get; set; }
    public int Attempts { get; set; }
    public DateTimeOffset EnqueuedAt { get; set; }
    public DateTimeOffset? LeasedUntil { get; set; }
}

/// <summary>A queue of side requests with leases, apart from pipeline_jobs so a side request never blocks or counts as a job.</summary>
public sealed class SideRequestQueue(TatlDbContext db) : ISideRequestQueue
{
    public async Task<bool> Enqueue(TenantId tenant, Guid recordingId, string kind, string key, CancellationToken ct) => await db.Database.ExecuteSqlAsync($"""
        INSERT INTO side_requests (id, provider, user_id, recording_id, kind, key, status, attempts, enqueued_at)
        VALUES ({Guid.NewGuid()}, {tenant.Provider}, {tenant.UserId}, {recordingId}, {kind}, {key}, 'Pending', 0, now())
        ON CONFLICT (recording_id, kind, key) WHERE status IN ('Pending', 'Leased') DO NOTHING
        """, ct) > 0;

    public async Task<SideRequest?> Lease(TimeSpan duration, CancellationToken ct)
    {
        var seconds = duration.TotalSeconds;
        await db.Database.ExecuteSqlAsync($"""
            UPDATE side_requests SET status = 'Failed', reason = 'internal', leased_until = NULL
            WHERE status = 'Leased' AND leased_until < now() AND attempts >= {PostgresJobQueue.MaxAttempts}
            """, ct);
        var rows = await db.Database.SqlQuery<LeasedRow>($"""
            WITH picked AS (
                SELECT id FROM side_requests
                WHERE status = 'Pending' OR (status = 'Leased' AND leased_until < now())
                ORDER BY enqueued_at
                FOR UPDATE SKIP LOCKED
                LIMIT 1)
            UPDATE side_requests s SET status = 'Leased', attempts = s.attempts + 1, leased_until = now() + make_interval(secs => {seconds})
            FROM picked WHERE s.id = picked.id
            RETURNING s.id, s.provider, s.user_id, s.recording_id, s.kind, s.key
            """).ToListAsync(ct);
        return rows.Count == 0 ? null : new SideRequest(rows[0].Id, new TenantId(rows[0].Provider, rows[0].UserId), rows[0].RecordingId, rows[0].Kind, rows[0].Key);
    }

    public Task Complete(SideRequest request, CancellationToken ct) => Finish(request, "Done", null, ct);

    public Task Fail(SideRequest request, string reason, CancellationToken ct) => Finish(request, "Failed", reason, ct);

    private Task Finish(SideRequest request, string status, string? reason, CancellationToken ct) => db.Database.ExecuteSqlAsync($"""
        UPDATE side_requests SET status = {status}, reason = {reason}, leased_until = NULL WHERE id = {request.Id}
        """, ct);

    public async Task<SideRequestState?> Latest(TenantId tenant, Guid recordingId, string kind, string key, CancellationToken ct)
    {
        var row = await db.SideRequests.AsNoTracking()
            .Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.RecordingId == recordingId && r.Kind == kind && r.Key == key)
            .OrderByDescending(r => r.EnqueuedAt).FirstOrDefaultAsync(ct);
        return row is null ? null : new SideRequestState(Enum.Parse<SideRequestStatus>(row.Status), row.Reason);
    }

    private sealed record LeasedRow(Guid Id, string Provider, string UserId, Guid RecordingId, string Kind, string Key);
}
