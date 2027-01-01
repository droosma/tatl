using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Tatl.Adapters;

namespace Tatl.Host.Tests;

public sealed class StorageTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory("tatl-test-web-").FullName;

    public void Dispose() => Directory.Delete(root, true);

    private static WebApplicationFactory<Program> Host(string? dataRoot) =>
        new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
        {
            b.UseEnvironment("Development");
            if (dataRoot is not null) b.UseSetting("Storage:DataRoot", dataRoot);
        });

    [Fact]
    public void Host_uses_the_configured_data_root()
    {
        using var host = Host(root);
        Assert.Equal(root, host.Services.GetRequiredService<IOptions<TatlStorageOptions>>().Value.DataRoot);
    }

    [Theory]
    [InlineData("")]
    [InlineData("data")]
    public void Host_refuses_a_missing_or_relative_data_root(string value) =>
        Assert.Throws<OptionsValidationException>(() => Host(value).CreateClient());

    [Fact]
    public async Task Root_serves_the_pwa_in_Development()
    {
        using var host = Host(root);
        var response = await host.CreateClient().GetAsync("/");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Contains("<html", await response.Content.ReadAsStringAsync(), StringComparison.OrdinalIgnoreCase);
    }

    [Trait("Backend", "Postgres")]
    [Fact]
    public async Task MigrateOnStart_migrates_a_fresh_database()
    {
        await using var postgres = new Testcontainers.PostgreSql.PostgreSqlBuilder("postgres:17-alpine").Build();
        await postgres.StartAsync();
        using var host = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseEnvironment("Development")
            .UseSetting("Storage:DataRoot", root)
            .UseSetting("ConnectionStrings:Tatl", postgres.GetConnectionString())
            .UseSetting("Database:MigrateOnStart", "true"));
        host.CreateClient();

        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<Tatl.Adapters.Postgres.TatlDbContext>();
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.NotEmpty(await db.Database.GetAppliedMigrationsAsync());
    }
}
