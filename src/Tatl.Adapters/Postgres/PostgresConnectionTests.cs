using Microsoft.EntityFrameworkCore;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

public sealed class ConnectionTestRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string Service { get; set; } = "";
    public string Status { get; set; } = nameof(ConnectionTestStatus.Pending);
    public string? Reason { get; set; }
    public Guid RequestId { get; set; }
    public int Attempts { get; set; }
    public DateTimeOffset RequestedAt { get; set; }
    public DateTimeOffset? LeasedUntil { get; set; }
    public DateTimeOffset? FinishedAt { get; set; }
}

public sealed class PostgresConnectionTests(TatlDbContext db) : IConnectionTests
{
    public async Task Request(TenantId tenant, ConnectionService service, CancellationToken ct) => await db.Database.ExecuteSqlAsync($"""
        INSERT INTO connection_tests (provider, user_id, service, status, request_id, attempts, requested_at)
        VALUES ({tenant.Provider}, {tenant.UserId}, {service.ToString()}, 'Pending', {Guid.NewGuid()}, 0, now())
        ON CONFLICT (provider, user_id, service) DO UPDATE
        SET status = 'Pending', reason = NULL, request_id = excluded.request_id, attempts = 0,
            requested_at = excluded.requested_at, leased_until = NULL, finished_at = NULL
        WHERE connection_tests.status IN ('Passed', 'Failed')
           OR (connection_tests.status = 'Running' AND connection_tests.leased_until < now())
        """, ct);

    public async Task<ConnectionTest?> Get(TenantId tenant, ConnectionService service, CancellationToken ct)
    {
        var name = service.ToString();
        var row = await db.ConnectionTests.AsNoTracking()
            .FirstOrDefaultAsync(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.Service == name, ct);
        return row is null ? null : new ConnectionTest(service, Enum.Parse<ConnectionTestStatus>(row.Status), row.Reason, row.RequestedAt, row.FinishedAt);
    }

    public async Task<LeasedConnectionTest?> Lease(TimeSpan duration, CancellationToken ct)
    {
        var seconds = duration.TotalSeconds;
        await db.Database.ExecuteSqlAsync($"""
            UPDATE connection_tests SET status = 'Failed', reason = 'internal', leased_until = NULL, finished_at = now()
            WHERE status = 'Running' AND leased_until < now() AND attempts >= {IConnectionTests.MaxAttempts}
            """, ct);
        var rows = await db.Database.SqlQuery<LeasedRow>($"""
            WITH picked AS (
                SELECT provider, user_id, service FROM connection_tests
                WHERE status = 'Pending' OR (status = 'Running' AND leased_until < now() AND attempts < {IConnectionTests.MaxAttempts})
                ORDER BY requested_at
                FOR UPDATE SKIP LOCKED
                LIMIT 1)
            UPDATE connection_tests t SET status = 'Running', attempts = t.attempts + 1, leased_until = now() + make_interval(secs => {seconds})
            FROM picked WHERE t.provider = picked.provider AND t.user_id = picked.user_id AND t.service = picked.service
            RETURNING t.provider, t.user_id, t.service, t.request_id
            """).ToListAsync(ct);
        return rows.Count == 0 ? null : new LeasedConnectionTest(new TenantId(rows[0].Provider, rows[0].UserId), Enum.Parse<ConnectionService>(rows[0].Service), rows[0].RequestId);
    }

    public async Task Finish(LeasedConnectionTest test, string? reason, CancellationToken ct)
    {
        var status = (reason is null ? ConnectionTestStatus.Passed : ConnectionTestStatus.Failed).ToString();
        await db.Database.ExecuteSqlAsync($"""
            UPDATE connection_tests SET status = {status}, reason = {reason}, leased_until = NULL, finished_at = now()
            WHERE provider = {test.Tenant.Provider} AND user_id = {test.Tenant.UserId} AND service = {test.Service.ToString()} AND request_id = {test.RequestId}
            """, ct);
    }

    private sealed record LeasedRow(string Provider, string UserId, string Service, Guid RequestId);
}

internal static class ConnectionTestRows
{
    /// <summary>For the connection stores: they call it in the transaction that changes the connection.</summary>
    public static Task DeleteConnectionTest(this TatlDbContext db, TenantId tenant, ConnectionService service, CancellationToken ct)
    {
        var name = service.ToString();
        return db.ConnectionTests.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.Service == name).ExecuteDeleteAsync(ct);
    }
}
