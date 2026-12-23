using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters;

public sealed class SpeechConnectionRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string Endpoint { get; set; } = "";
    public string ProtectedKey { get; set; } = "";
    public string KeyLast4 { get; set; } = "";
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class SpeechConnectionStore(TatlDbContext db, IDataProtectionProvider provider, ILogger<SpeechConnectionStore> logger) : ISpeechConnectionStore
{
    public const string Purpose = "Tatl.SpeechKey.v2";

    public async Task Save(TenantId tenant, Uri endpoint, string plainKey, CancellationToken ct)
    {
        var row = await db.SpeechConnections.FindAsync([tenant.Provider, tenant.UserId], ct);
        if (row is null)
        {
            db.SpeechConnections.Add(row = new SpeechConnectionRow { Provider = tenant.Provider, UserId = tenant.UserId });
        }

        row.Endpoint = endpoint.AbsoluteUri;
        (row.ProtectedKey, row.KeyLast4) = TenantProtector.Protect(provider, Purpose, tenant, plainKey);
        row.UpdatedAt = DateTimeOffset.UtcNow;
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.SaveChangesAsync(ct);
        await db.DeleteConnectionTest(tenant, ConnectionService.Speech, ct);
        await transaction.CommitAsync(ct);
    }

    public async Task<SpeechConnection?> Get(TenantId tenant, CancellationToken ct) =>
        await db.SpeechConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).FirstOrDefaultAsync(ct) is { } r
            ? new SpeechConnection(tenant, new Uri(r.Endpoint), r.KeyLast4, r.UpdatedAt)
            : null;

    public async Task<string?> UnprotectKey(TenantId tenant, CancellationToken ct)
    {
        if (await db.SpeechConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).Select(r => r.ProtectedKey).FirstOrDefaultAsync(ct) is not { } p)
        {
            return null;
        }

        return TenantProtector.TryUnprotect(provider, Purpose, tenant, p, logger, "Speech key");
    }

    public async Task Delete(TenantId tenant, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.SpeechConnections.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).ExecuteDeleteAsync(ct);
        await db.DeleteConnectionTest(tenant, ConnectionService.Speech, ct);
        await transaction.CommitAsync(ct);
    }
}
