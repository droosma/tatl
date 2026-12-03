using Microsoft.AspNetCore.DataProtection;
using System.Security.Cryptography;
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
    public string Model { get; set; } = "";
    public DateTimeOffset SavedAt { get; set; }
}

public sealed class ClaudeConnectionStore(TatlDbContext db, IDataProtectionProvider provider, ILogger<ClaudeConnectionStore> logger) : IClaudeConnectionStore
{
    public const string Purpose = "Tatl.ClaudeToken.v1";

    public async Task Save(TenantId tenant, string? plainToken, string model, CancellationToken ct)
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

        row.Model = model;
        if (plainToken is not null)
        {
            row.ProtectedToken = TenantProtector.For(provider, Purpose, tenant).Protect(plainToken);
            row.TokenLast4 = plainToken[^4..];
            row.SavedAt = DateTimeOffset.UtcNow;
        }

        await db.SaveChangesAsync(ct);
    }

    public async Task<ClaudeConnection?> Get(TenantId tenant, CancellationToken ct) =>
        await db.ClaudeConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).FirstOrDefaultAsync(ct) is { } r
            ? new ClaudeConnection(tenant, r.TokenLast4, r.Model, r.SavedAt)
            : null;

    public async Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct)
    {
        if (await db.ClaudeConnections.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).Select(r => r.ProtectedToken).FirstOrDefaultAsync(ct) is not { } p)
        {
            return null;
        }

        try
        {
            return TenantProtector.For(provider, Purpose, tenant).Unprotect(p);
        }
        catch (CryptographicException)
        {
            logger.LogWarning("The stored Claude token for tenant {Tenant} does not decrypt. Save the token again.", tenant);
            return null;
        }
    }

    public async Task Delete(TenantId tenant, CancellationToken ct) =>
        await db.ClaudeConnections.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId).ExecuteDeleteAsync(ct);
}
