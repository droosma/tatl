using Tatl.Core;

namespace Tatl.TestSupport;

/// <summary>The in-memory join store. It follows the same rules as the Postgres store.</summary>
/// <param name="owns">True when the recording exists and belongs to the tenant; Postgres reads this from <c>recordings</c>.</param>
public sealed class InMemoryRecordingJoins(Func<TenantId, Guid, bool> owns) : IRecordingJoins
{
    private sealed record Row(TenantId Tenant, Guid JoinedId, Guid PartId, int Position);

    private readonly Lock gate = new();
    private readonly List<Row> rows = [];

    public Task Add(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct)
    {
        lock (gate)
        {
            if (!partIds.Append(joinedId).All(id => owns(tenant, id)))
                throw new InvalidOperationException("A recording of the join was not found.");
            if (partIds.Distinct().Count() != partIds.Count || rows.Any(r => partIds.Contains(r.PartId)))
                throw new InvalidOperationException("A part is already in a join.");
            rows.AddRange(partIds.Select((part, i) => new Row(tenant, joinedId, part, i + 1)));
        }
        return Task.CompletedTask;
    }

    public Task<IReadOnlyList<Guid>> PartsOf(TenantId tenant, Guid joinedId, CancellationToken ct) =>
        Read<IReadOnlyList<Guid>>(tenant, mine => [.. mine.Where(r => r.JoinedId == joinedId).OrderBy(r => r.Position).Select(r => r.PartId)]);

    public Task<Guid?> JoinedOf(TenantId tenant, Guid partId, CancellationToken ct) =>
        Read(tenant, mine => mine.SingleOrDefault(r => r.PartId == partId)?.JoinedId);

    public Task<IReadOnlyDictionary<Guid, int>> JoinedCounts(TenantId tenant, CancellationToken ct) =>
        Read<IReadOnlyDictionary<Guid, int>>(tenant, mine => mine.GroupBy(r => r.JoinedId).ToDictionary(g => g.Key, g => g.Count()));

    public Task<IReadOnlySet<Guid>> AllParts(TenantId tenant, CancellationToken ct) =>
        Read<IReadOnlySet<Guid>>(tenant, mine => mine.Select(r => r.PartId).ToHashSet());

    public Task Remove(TenantId tenant, Guid joinedId, CancellationToken ct)
    {
        lock (gate) rows.RemoveAll(r => r.Tenant == tenant && r.JoinedId == joinedId);
        return Task.CompletedTask;
    }

    /// <summary>Call when a fake repository deletes a recording: the cascade of the Postgres foreign keys.</summary>
    public void RecordingDeleted(Guid recordingId)
    {
        lock (gate) rows.RemoveAll(r => r.JoinedId == recordingId || r.PartId == recordingId);
    }

    private Task<T> Read<T>(TenantId tenant, Func<IEnumerable<Row>, T> query)
    {
        lock (gate) return Task.FromResult(query(rows.Where(r => r.Tenant == tenant)));
    }
}
