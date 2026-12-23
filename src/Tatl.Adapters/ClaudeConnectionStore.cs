using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters;

public sealed class ClaudeConnectionRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string ProtectedToken { get; set; } = "";
    public string TokenLast4 { get; set; } = "";
    public DateTimeOffset SavedAt { get; set; }
}

public sealed class ClaudeConnectionStore(TatlDbContext db, IDataProtectionProvider provider, ILogger<ClaudeConnectionStore> logger) : IClaudeConnectionStore
{
    public const string Purpose = "Tatl.ClaudeToken.v1";

    public async Task Save(TenantId tenant, string? plainToken, CancellationToken ct)
    {
        var row = await db.ClaudeConnections.FindAsync([tenant.Provider, tenant.UserId], ct);
        if (row is null)
        {
            if (plainToken is null)
            {
                throw new InvalidOperationException("No Claude token is stored and none was given.");
            }

            db.ClaudeConnections.Add(row = new ClaudeConnectionRow { Provider = tenant.Provider, UserId = tenant.UserId });
        }

        if (plainToken is null)
        {
            return; // the stored values do not change, so the test result stays
        }

        (row.ProtectedToken, row.TokenLast4) = TenantProtector.Protect(provider, Purpose, tenant, plainToken);
        row.SavedAt = DateTimeOffset.UtcNow;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.SaveChangesAsync(ct);
        await db.DeleteConnectionTest(tenant, ConnectionService.Claude, ct);
        await transaction.CommitAsync(ct);
    }

    public async Task<ClaudeConnection?> Get(TenantId tenant, CancellationToken ct) =>
        await db.ClaudeConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).FirstOrDefaultAsync(ct) is { } r
            ? new ClaudeConnection(tenant, r.TokenLast4, r.SavedAt)
            : null;

    public async Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct)
    {
        if (await db.ClaudeConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).Select(r => r.ProtectedToken).FirstOrDefaultAsync(ct) is not { } p)
        {
            return null;
        }

        return TenantProtector.TryUnprotect(provider, Purpose, tenant, p, logger, "Claude token");
    }

    public async Task Delete(TenantId tenant, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.ClaudeConnections.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).ExecuteDeleteAsync(ct);
        await db.DeleteConnectionTest(tenant, ConnectionService.Claude, ct);
        await transaction.CommitAsync(ct);
    }
}
