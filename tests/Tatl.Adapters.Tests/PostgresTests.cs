using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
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
        services.AddSingleton<ISpeechKeyProtector, SpeechKeyProtector>();
        services.AddScoped<ISpeechConnectionStore, SpeechConnectionStore>();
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

    [Fact]
    public async Task Speech_store_encrypts_the_key_and_isolates_tenants()
    {
        const string key = "0123456789abcdefABCD";
        var one = new TenantId("github:1");
        var endpoint = new Uri("https://mine.cognitiveservices.azure.com/");
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        var store = services.GetRequiredService<ISpeechConnectionStore>();

        await store.Save(one, endpoint, key, default);
        await store.Save(one, endpoint, key, default); // upsert

        var raw = await services.GetRequiredService<TatlDbContext>().SpeechConnections.AsNoTracking().SingleAsync();
        Assert.DoesNotContain(key, raw.ProtectedKey);
        Assert.Equal("ABCD", (await store.Get(one, default))!.KeyLast4);
        Assert.Equal(key, await store.UnprotectKey(one, default));
        Assert.Null(await store.Get(new TenantId("github:2"), default));
        Assert.Null(await store.UnprotectKey(new TenantId("github:2"), default));

        await store.Delete(one, default);
        Assert.Null(await store.Get(one, default));
    }
}
