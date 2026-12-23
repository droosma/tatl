using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Tatl.Core;

namespace Tatl.Adapters;

/// <summary>Shared by the host and the worker. Both must point at the same absolute directory.</summary>
public sealed class TatlStorageOptions
{
    public const string Section = "Storage";

    [Required]
    public string DataRoot { get; set; } = "";

    /// <summary>Validates Storage:DataRoot at start and registers the disk artifact store on it.</summary>
    public static IServiceCollection AddTatlStorage(IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<TatlStorageOptions>()
            .Bind(configuration.GetSection(Section))
            .ValidateDataAnnotations()
            .Validate(o => Path.IsPathFullyQualified(o.DataRoot), "Storage:DataRoot must be an absolute path.")
            .ValidateOnStart();
        services.AddSingleton(sp => new DiskArtifactStore(sp.GetRequiredService<IOptions<TatlStorageOptions>>().Value.DataRoot));
        services.AddSingleton<ITenantFiles>(sp => sp.GetRequiredService<DiskArtifactStore>());
        return services.AddSingleton<IArtifactStore>(sp => sp.GetRequiredService<DiskArtifactStore>());
    }
}
