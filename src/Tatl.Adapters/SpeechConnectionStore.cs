using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters;

public sealed class SpeechKeyProtector(IDataProtectionProvider provider) : ISpeechKeyProtector
{
    private readonly IDataProtector protector = provider.CreateProtector("Tatl.SpeechKey.v1");

    public string Protect(string plainKey) => protector.Protect(plainKey);

    public string Unprotect(string protectedKey) => protector.Unprotect(protectedKey);
}

public sealed class SpeechConnectionRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string Endpoint { get; set; } = "";
    public string ProtectedKey { get; set; } = "";
    public string KeyLast4 { get; set; } = "";
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class SpeechConnectionStore(TatlDbContext db, ISpeechKeyProtector protector) : ISpeechConnectionStore
{
    public async Task Save(TenantId tenant, Uri endpoint, string plainKey, CancellationToken ct)
    {
        var row = await db.SpeechConnections.FindAsync([tenant.Provider, tenant.UserId], ct);
        if (row is null)
        {
            db.SpeechConnections.Add(row = new SpeechConnectionRow { Provider = tenant.Provider, UserId = tenant.UserId });
        }

        row.Endpoint = endpoint.AbsoluteUri;
        row.ProtectedKey = protector.Protect(plainKey);
        row.KeyLast4 = plainKey[^4..];
        row.UpdatedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync(ct);
    }

    public async Task<SpeechConnection?> Get(TenantId tenant, CancellationToken ct) =>
        await db.SpeechConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).FirstOrDefaultAsync(ct) is { } r
            ? new SpeechConnection(tenant, new Uri(r.Endpoint), r.KeyLast4, r.UpdatedAt)
            : null;

    public async Task<string?> UnprotectKey(TenantId tenant, CancellationToken ct) =>
        await db.SpeechConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).Select(r => r.ProtectedKey).FirstOrDefaultAsync(ct) is { } p
            ? protector.Unprotect(p)
            : null;

    public async Task Delete(TenantId tenant, CancellationToken ct) =>
        await db.SpeechConnections.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).ExecuteDeleteAsync(ct);
}
