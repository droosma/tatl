using System.Security.Cryptography.X509Certificates;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Tatl.Adapters.Postgres;

namespace Tatl.Adapters;

public static class TatlDataProtection
{
    /// <summary>
    /// Key ring in Postgres, encrypted with the PFX at DataProtection:CertificatePath.
    /// The password comes from DataProtection:CertificatePassword (env var or user secrets).
    /// Outside Development a missing or unreadable certificate throws at startup.
    /// </summary>
    public static IDataProtectionBuilder AddTatlDataProtection(this IServiceCollection services,
        IConfiguration config, IHostEnvironment env)
    {
        var builder = services.AddDataProtection().SetApplicationName("tatl").PersistKeysToDbContext<TatlDbContext>();
        var path = config["DataProtection:CertificatePath"];
        if (string.IsNullOrWhiteSpace(path))
        {
            if (!env.IsDevelopment())
                throw new InvalidOperationException("DataProtection:CertificatePath is required outside Development.");
            services.AddOptions<KeyManagementOptions>().Configure<ILoggerFactory>((_, loggers) =>
                loggers.CreateLogger("Tatl.DataProtection").LogWarning(
                    "DataProtection:CertificatePath is not set. The key ring is stored unprotected. Development only."));
            return builder;
        }
        var certificate = X509CertificateLoader.LoadPkcs12FromFile(path, config["DataProtection:CertificatePassword"]);
        return builder.ProtectKeysWithCertificate(certificate);
    }
}
