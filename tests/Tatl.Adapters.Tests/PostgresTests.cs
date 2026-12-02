using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Adapters.Postgres;
using Testcontainers.PostgreSql;

namespace Tatl.Adapters.Tests;

[Trait("Backend", "Postgres")]
public class PostgresTests : IAsyncLifetime
{
    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();

    public Task InitializeAsync() => postgres.StartAsync();

    public Task DisposeAsync() => postgres.DisposeAsync().AsTask();

    private ServiceProvider Services()
    {
        var services = new ServiceCollection();
        services.AddDbContext<TatlDbContext>(options => TatlDbContext.Configure(options, postgres.GetConnectionString()));
        services.AddDataProtection().SetApplicationName("tatl").PersistKeysToDbContext<TatlDbContext>();
        return services.BuildServiceProvider();
    }

    [Fact]
    public async Task Migration_applies_and_data_protection_keys_persist()
    {
        string protectedText;
        using (var first = Services())
        {
            await first.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
            protectedText = first.GetRequiredService<IDataProtectionProvider>().CreateProtector("test").Protect("secret");
        }

        // A new service provider (a restart) reads the stored key.
        using var second = Services();
        var db = second.GetRequiredService<TatlDbContext>();
        Assert.Empty(await db.Database.GetPendingMigrationsAsync());
        Assert.NotEmpty(await db.DataProtectionKeys.ToListAsync());
        Assert.Equal("secret", second.GetRequiredService<IDataProtectionProvider>().CreateProtector("test").Unprotect(protectedText));
    }
}
