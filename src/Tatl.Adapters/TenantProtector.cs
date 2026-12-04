using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging;
using System.Security.Cryptography;
using Tatl.Core;

namespace Tatl.Adapters;

/// <summary>Builds a Data Protection protector bound to one tenant, so ciphertext from one tenant never decrypts for another.</summary>
public static class TenantProtector
{
    public static IDataProtector For(IDataProtectionProvider provider, string purpose, TenantId tenant) =>
        provider.CreateProtector(purpose, tenant.Provider, tenant.UserId);

    /// <summary>Protects a secret for one tenant and returns the ciphertext with the last 4 characters for display.</summary>
    public static (string Protected, string Last4) Protect(IDataProtectionProvider provider, string purpose, TenantId tenant, string plain) =>
        (For(provider, purpose, tenant).Protect(plain), plain[^4..]);

    /// <summary>Unprotects a stored secret. Returns null and logs a warning when it does not decrypt.</summary>
    public static string? TryUnprotect(IDataProtectionProvider provider, string purpose, TenantId tenant, string stored, ILogger logger, string what)
    {
        try
        {
            return For(provider, purpose, tenant).Unprotect(stored);
        }
        catch (CryptographicException)
        {
            logger.LogWarning("The stored {What} for tenant {Tenant} does not decrypt. Save it again.", what, tenant);
            return null;
        }
    }
}
