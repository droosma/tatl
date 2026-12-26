using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Tatl.Adapters;

namespace Tatl.Host.Tests;

[Collection(nameof(ProcessEnvironment))]
public sealed class ReleaseSettingsTests : IDisposable
{
    private const string Variable = "OneDrive__ClientId";

    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("tatl-release-");
    private readonly string? before = Environment.GetEnvironmentVariable(Variable);

    public void Dispose()
    {
        Environment.SetEnvironmentVariable(Variable, before);
        root.Delete(recursive: true);
    }

    [Theory]
    [InlineData(null, "release-id")]
    [InlineData("own-id", "own-id")]
    public void The_client_id_of_the_environment_wins_over_the_one_of_the_release(string? own, string used)
    {
        File.WriteAllText(Path.Combine(root.FullName, "appsettings.json"), """{ "OneDrive": { "ClientId": "release-id" } }""");
        Environment.SetEnvironmentVariable(Variable, own);
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root.FullName, EnvironmentName = "Production" });

        using var services = builder.Services.AddOneDriveClient(builder.Configuration).BuildServiceProvider();

        Assert.Equal(used, services.GetRequiredService<IOptions<OneDriveOptions>>().Value.ClientId);
    }
}
