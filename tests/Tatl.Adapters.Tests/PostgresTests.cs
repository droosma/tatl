using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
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

    [Fact]
    public async Task Repository_is_tenant_scoped()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repository = new PostgresRecordingRepository(db);
        var a = new TenantId("github", "1");
        var b = new TenantId("github", "2");
        var recording = new Recording(Guid.NewGuid(), a, "a.m4a", "audio/mp4", 10, DateTimeOffset.UtcNow, null, "a",
            ["ann"], ["tag"], "", RecordingState.Uploaded, null);
        await repository.Add(recording, default);

        Assert.Equal(["ann"], (await repository.Get(a, recording.Id, default))!.Attendees);
        Assert.Null(await repository.Get(b, recording.Id, default));
        Assert.Empty(await repository.List(b, default));
        Assert.Single(await repository.List(a, default));

        await repository.Update(recording with { State = RecordingState.Queued, Tags = ["x", "y"] }, default);
        var updated = (await repository.Get(a, recording.Id, default))!;
        Assert.Equal(RecordingState.Queued, updated.State);
        Assert.Equal(["x", "y"], updated.Tags);
        await Assert.ThrowsAsync<KeyNotFoundException>(() => repository.Update(recording with { Tenant = b }, default));
    }

    [Fact]
    public async Task Concurrent_leases_never_return_the_same_job()
    {
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        var tenant = new TenantId("github", "1");
        var ids = Enumerable.Range(0, 20).Select(_ => Guid.NewGuid()).ToList();
        foreach (var id in ids) await new PostgresJobQueue(NewDb()).Enqueue(tenant, id, default);

        var leases = await Task.WhenAll(Enumerable.Range(0, 40).Select(_ => Task.Run(
            () => new PostgresJobQueue(NewDb()).Lease(TimeSpan.FromMinutes(1), default))));

        var got = leases.Where(l => l is not null).Select(l => l!.JobId).ToList();
        Assert.Equal(20, got.Count);
        Assert.Equal(got.Count, got.Distinct().Count());
    }

    [Fact]
    public async Task Expired_lease_is_leasable_again_and_the_old_lease_cannot_complete()
    {
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        var queue = new PostgresJobQueue(NewDb());
        var recordingId = Guid.NewGuid();
        await queue.Enqueue(new TenantId("github", "1"), recordingId, default);

        var first = (await queue.Lease(TimeSpan.FromMilliseconds(50), default))!;
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
        await Task.Delay(200);
        var second = (await queue.Lease(TimeSpan.FromMinutes(1), default))!;

        Assert.Equal(first.JobId, second.JobId);
        Assert.Equal(recordingId, second.RecordingId);
        await queue.Complete(first, default); // stale token: no effect
        Assert.Equal("Leased", (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Status);
        await queue.Complete(second, default);
        Assert.Equal("Done", (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Status);
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
    }

    [Fact]
    public async Task Step_store_upserts()
    {
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        var store = new PostgresStepStore(NewDb());
        var id = Guid.NewGuid();
        Assert.Null(await store.Get(id, "convert", default));
        await store.Put(new StepRecord(id, "convert", "f1", "a.wav", DateTimeOffset.UtcNow), default);
        await store.Put(new StepRecord(id, "convert", "f2", "b.wav", DateTimeOffset.UtcNow), default);
        var got = (await store.Get(id, "convert", default))!;
        Assert.Equal(("f2", "b.wav"), (got.Fingerprint, got.ArtifactName));
    }

    private TatlDbContext NewDb()
    {
        var options = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(options, postgres.GetConnectionString());
        return new TatlDbContext(options.Options);
    }

    [Fact]
    public async Task Repository_stores_a_recorded_at_with_a_local_offset()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repository = new PostgresRecordingRepository(db);
        var tenant = new TenantId("github", "1");
        var at = new DateTimeOffset(2026, 10, 22, 14, 8, 22, TimeSpan.FromHours(2));
        var recording = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 10, at, at, "a", [], [], "", RecordingState.Uploaded, null);
        await repository.Add(recording, default);
        await repository.Update(recording with { RecordedAt = at.AddHours(1) }, default);

        Assert.Equal(at.AddHours(1), (await repository.Get(tenant, recording.Id, default))!.RecordedAt);
    }
}
