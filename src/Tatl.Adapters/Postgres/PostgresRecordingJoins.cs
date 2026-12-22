using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

/// <summary>One part of a joined recording. The foreign keys cascade, so deleting either recording removes the row.</summary>
public sealed class RecordingJoinRow
{
    public Guid JoinedId { get; set; }
    public Guid PartId { get; set; }
    public int Position { get; set; }
}

/// <summary>The rows carry no tenant: every query joins <c>recordings</c> and filters on its provider and user_id.</summary>
public sealed class PostgresRecordingJoins(TatlDbContext db) : IRecordingJoins
{
    public async Task Add(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct)
    {
        var parts = partIds.ToArray();
        var ids = parts.Append(joinedId).Distinct().ToList();
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        if (await Owned(tenant).CountAsync(r => ids.Contains(r.Id), ct) != ids.Count)
            throw new InvalidOperationException("A recording of the join was not found.");
        try
        {
            await db.Database.ExecuteSqlAsync($"""
                INSERT INTO recording_joins (joined_id, part_id, position)
                SELECT {joinedId}, p.id, p.position FROM unnest({parts}) WITH ORDINALITY AS p(id, position)
                """, ct);
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            throw new InvalidOperationException("A part is already in a join.", e);
        }
        await tx.CommitAsync(ct);
    }

    public async Task<IReadOnlyList<Guid>> PartsOf(TenantId tenant, Guid joinedId, CancellationToken ct) =>
        await Rows(tenant).Where(j => j.JoinedId == joinedId).OrderBy(j => j.Position).Select(j => j.PartId).ToListAsync(ct);

    public async Task<Guid?> JoinedOf(TenantId tenant, Guid partId, CancellationToken ct) =>
        await Rows(tenant).Where(j => j.PartId == partId).Select(j => (Guid?)j.JoinedId).SingleOrDefaultAsync(ct);

    public async Task<IReadOnlyDictionary<Guid, int>> JoinedCounts(TenantId tenant, CancellationToken ct) =>
        await Rows(tenant).GroupBy(j => j.JoinedId).Select(g => new { g.Key, Count = g.Count() }).ToDictionaryAsync(g => g.Key, g => g.Count, ct);

    public async Task<IReadOnlySet<Guid>> AllParts(TenantId tenant, CancellationToken ct) =>
        await Rows(tenant).Select(j => j.PartId).ToHashSetAsync(ct);

    public async Task Remove(TenantId tenant, Guid joinedId, CancellationToken ct) =>
        await Rows(tenant).Where(j => j.JoinedId == joinedId).ExecuteDeleteAsync(ct);

    private IQueryable<RecordingRow> Owned(TenantId tenant) =>
        db.Recordings.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId);

    private IQueryable<RecordingJoinRow> Rows(TenantId tenant) =>
        db.RecordingJoins.AsNoTracking().Where(j => Owned(tenant).Any(r => r.Id == j.JoinedId));
}
