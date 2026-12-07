using Microsoft.EntityFrameworkCore;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

public sealed class WorkerHeartbeatRow
{
    public string Worker { get; set; } = "";
    public DateTimeOffset SeenAt { get; set; }
}

public sealed class PostgresWorkerHeartbeat(TatlDbContext db) : IWorkerHeartbeat
{
    public Task Beat(string worker, CancellationToken ct) => db.Database.ExecuteSqlAsync(
        $"INSERT INTO worker_heartbeats (worker, seen_at) VALUES ({worker}, now()) ON CONFLICT (worker) DO UPDATE SET seen_at = now()", ct);

    public async Task<DateTimeOffset?> Latest(CancellationToken ct) =>
        await db.WorkerHeartbeats.AsNoTracking().MaxAsync(r => (DateTimeOffset?)r.SeenAt, ct);
}
