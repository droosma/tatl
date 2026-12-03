using Microsoft.AspNetCore.DataProtection;
using Tatl.Core;

namespace Tatl.Adapters;

/// <summary>Builds a Data Protection protector bound to one tenant, so ciphertext from one tenant never decrypts for another.</summary>
public static class TenantProtector
{
    public static IDataProtector For(IDataProtectionProvider provider, string purpose, TenantId tenant) =>
        provider.CreateProtector(purpose, tenant.Provider, tenant.UserId);
}
