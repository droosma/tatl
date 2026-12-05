using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

/// <summary>The row of the output_types table. A unique index on (provider, user_id, lower(name)) lives in the migration.</summary>
public sealed class OutputTypeRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public Guid Id { get; set; }
    public string Name { get; set; } = "";
    public string Instructions { get; set; } = "";
    public DateTimeOffset UpdatedAt { get; set; }
    public string? StatusLine { get; set; }

    public OutputType ToType() => new(Id, new TenantId(Provider, UserId), Name, Instructions, UpdatedAt, StatusLine);
}

public sealed class PostgresOutputTypeRepository(TatlDbContext db) : IOutputTypeRepository
{
    private IQueryable<OutputTypeRow> Mine(TenantId t) => db.OutputTypes.Where(r => r.Provider == t.Provider && r.UserId == t.UserId);

    public async Task<IReadOnlyList<OutputType>> List(TenantId tenant, CancellationToken ct) =>
        (await Mine(tenant).AsNoTracking().OrderBy(r => r.UpdatedAt).ThenBy(r => r.Name).ToListAsync(ct)).Select(r => r.ToType()).ToList();

    public async Task<OutputType?> Get(TenantId tenant, Guid id, CancellationToken ct) =>
        (await Mine(tenant).AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct))?.ToType();

    public async Task<OutputType> EnsureSeeded(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null)
    {
        await Insert(tenant, Guid.NewGuid(), name, instructions, statusLine, ct);
        // The index compares lower(name), so read the row back the same way.
        var lower = name.ToLowerInvariant();
        return (await Mine(tenant).AsNoTracking().FirstAsync(r => r.Name.ToLower() == lower, ct)).ToType();
    }

    public async Task<OutputType> Add(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null)
    {
        var id = Guid.NewGuid();
        if (!await Insert(tenant, id, name, instructions, statusLine, ct)) throw new DuplicateNameException(name);
        return (await Get(tenant, id, ct))!;
    }

    public async Task<OutputType?> Update(TenantId tenant, Guid id, string name, string instructions, CancellationToken ct, string? statusLine = null)
    {
        var now = DateTimeOffset.UtcNow;
        try
        {
            return await Mine(tenant).Where(r => r.Id == id).ExecuteUpdateAsync(s => s
                .SetProperty(r => r.Name, name).SetProperty(r => r.Instructions, instructions).SetProperty(r => r.StatusLine, statusLine).SetProperty(r => r.UpdatedAt, now), ct) > 0
                ? await Get(tenant, id, ct) : null;
        }
        catch (Exception e) when ((e as PostgresException ?? e.InnerException as PostgresException)?.SqlState == PostgresErrorCodes.UniqueViolation)
        {
            throw new DuplicateNameException(name);
        }
    }

    // In use: a recording of the tenant that has not reached Writing yet, or waits in AwaitingType.
    private static readonly string[] BeforeWriting = ["Uploaded", "Queued", "AwaitingDetails", "Converting", "Transcribing", "Correcting", "AwaitingType"];

    public async Task<DeleteResult> Delete(TenantId tenant, Guid id, CancellationToken ct)
    {
        if (!await Mine(tenant).AnyAsync(r => r.Id == id, ct)) return new(DeleteOutcome.NotFound);
        var inUse = await db.Recordings.CountAsync(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.TypeId == id && BeforeWriting.Contains(r.State), ct);
        if (inUse > 0) return new(DeleteOutcome.InUse, inUse);
        return await Mine(tenant).Where(r => r.Id == id).ExecuteDeleteAsync(ct) > 0 ? new(DeleteOutcome.Deleted) : new(DeleteOutcome.NotFound);
    }

    /// <summary>Insert-if-missing. False when the name is taken.</summary>
    private async Task<bool> Insert(TenantId t, Guid id, string name, string instructions, string? statusLine, CancellationToken ct) =>
        await db.Database.ExecuteSqlAsync(
            $"INSERT INTO output_types (provider, user_id, id, name, instructions, status_line, updated_at) VALUES ({t.Provider}, {t.UserId}, {id}, {name}, {instructions}, {statusLine}, {DateTimeOffset.UtcNow}) ON CONFLICT DO NOTHING", ct) > 0;
}
