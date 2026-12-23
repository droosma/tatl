using Tatl.Core;

namespace Tatl.TestSupport;

/// <summary>The in-memory store all test projects use, with the rules of the Postgres store. An in-memory connection store calls <see cref="Remove"/> on save and delete.</summary>
public sealed class InMemoryConnectionTests : IConnectionTests
{
    private sealed record Row(ConnectionTest Test, Guid RequestId, int Attempts, DateTimeOffset? LeasedUntil);

    private readonly Dictionary<(TenantId Tenant, ConnectionService Service), Row> rows = [];

    public void Remove(TenantId tenant, ConnectionService service)
    {
        lock (rows) rows.Remove((tenant, service));
    }

    public Task Request(TenantId tenant, ConnectionService service, CancellationToken ct)
    {
        lock (rows)
        {
            var now = DateTimeOffset.UtcNow;
            if (rows.TryGetValue((tenant, service), out var old)
                && (old.Test.Status == ConnectionTestStatus.Pending || (old.Test.Status == ConnectionTestStatus.Running && old.LeasedUntil >= now)))
            {
                return Task.CompletedTask;
            }

            rows[(tenant, service)] = new Row(new ConnectionTest(service, ConnectionTestStatus.Pending, null, now, null), Guid.NewGuid(), 0, null);
        }

        return Task.CompletedTask;
    }

    public Task<ConnectionTest?> Get(TenantId tenant, ConnectionService service, CancellationToken ct)
    {
        lock (rows) return Task.FromResult(rows.TryGetValue((tenant, service), out var row) ? row.Test : null);
    }

    public Task<LeasedConnectionTest?> Lease(TimeSpan duration, CancellationToken ct)
    {
        lock (rows)
        {
            var now = DateTimeOffset.UtcNow;
            bool Expired(Row r) => r.Test.Status == ConnectionTestStatus.Running && r.LeasedUntil < now;
            foreach (var (key, row) in rows.Where(r => Expired(r.Value) && r.Value.Attempts >= IConnectionTests.MaxAttempts).ToList())
            {
                rows[key] = row with { Test = row.Test with { Status = ConnectionTestStatus.Failed, Reason = "internal", FinishedAt = now }, LeasedUntil = null };
            }

            var next = rows.Where(r => r.Value.Test.Status == ConnectionTestStatus.Pending || Expired(r.Value)).OrderBy(r => r.Value.Test.RequestedAt).ToList();
            if (next.Count == 0) return Task.FromResult<LeasedConnectionTest?>(null);
            var (picked, value) = next[0];
            rows[picked] = value with { Test = value.Test with { Status = ConnectionTestStatus.Running }, Attempts = value.Attempts + 1, LeasedUntil = now + duration };
            return Task.FromResult<LeasedConnectionTest?>(new LeasedConnectionTest(picked.Tenant, picked.Service, value.RequestId));
        }
    }

    public Task Finish(LeasedConnectionTest test, string? reason, CancellationToken ct)
    {
        lock (rows)
        {
            if (rows.TryGetValue((test.Tenant, test.Service), out var row) && row.RequestId == test.RequestId)
            {
                var status = reason is null ? ConnectionTestStatus.Passed : ConnectionTestStatus.Failed;
                rows[(test.Tenant, test.Service)] = row with { Test = row.Test with { Status = status, Reason = reason, FinishedAt = DateTimeOffset.UtcNow }, LeasedUntil = null };
            }
        }

        return Task.CompletedTask;
    }
}
