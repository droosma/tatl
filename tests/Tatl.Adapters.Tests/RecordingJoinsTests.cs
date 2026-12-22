using Microsoft.EntityFrameworkCore;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.TestSupport;

namespace Tatl.Adapters.Tests;

/// <summary>The contract of <see cref="IRecordingJoins"/>. Each store runs it through a subclass.</summary>
public abstract class RecordingJoinsContract
{
    protected static readonly TenantId One = new("github", "1");
    private static readonly TenantId Two = new("github", "2");

    protected abstract IRecordingJoins Joins();
    protected abstract Task<Guid> NewRecording(TenantId tenant);
    protected abstract Task DeleteRecording(TenantId tenant, Guid id);
    protected abstract Task<bool> Exists(TenantId tenant, Guid id);

    private async Task<(Guid J, Guid A, Guid B)> Joined()
    {
        var (j, a, b) = (await NewRecording(One), await NewRecording(One), await NewRecording(One));
        await Joins().Add(One, j, [a, b], default);
        return (j, a, b);
    }

    [Fact]
    public async Task Add_stores_the_parts_in_order()
    {
        var (j, a, b) = await Joined();
        var (k, c, d) = (await NewRecording(One), await NewRecording(One), await NewRecording(One));
        await Joins().Add(One, k, [d, c], default);

        Assert.Equal([a, b], await Joins().PartsOf(One, j, default));
        Assert.Equal([d, c], await Joins().PartsOf(One, k, default));
        Assert.Equal(j, await Joins().JoinedOf(One, a, default));
        Assert.Null(await Joins().JoinedOf(One, j, default));
        Assert.True((await Joins().AllParts(One, default)).SetEquals([a, b, c, d]));
        Assert.Equal(new Dictionary<Guid, int> { [j] = 2, [k] = 2 }, await Joins().JoinedCounts(One, default));
    }

    [Fact]
    public async Task Remove_unjoins_and_keeps_the_recordings()
    {
        var (j, a, b) = await Joined();

        await Joins().Remove(One, j, default);

        Assert.Null(await Joins().JoinedOf(One, a, default));
        Assert.Empty(await Joins().PartsOf(One, j, default));
        Assert.True(await Exists(One, a));
        Assert.True(await Exists(One, b));
    }

    [Fact]
    public async Task Deleting_the_joined_recording_removes_the_rows()
    {
        var (j, a, _) = await Joined();

        await DeleteRecording(One, j);

        Assert.Null(await Joins().JoinedOf(One, a, default));
        Assert.Empty(await Joins().AllParts(One, default));
        Assert.Empty(await Joins().JoinedCounts(One, default));
    }

    [Fact]
    public async Task Deleting_a_part_leaves_the_other_parts()
    {
        var (j, a, b) = await Joined();

        await DeleteRecording(One, a);

        Assert.Equal([b], await Joins().PartsOf(One, j, default));
        Assert.Equal(1, (await Joins().JoinedCounts(One, default))[j]);
    }

    [Fact]
    public async Task Add_refuses_a_part_of_another_join_and_writes_nothing()
    {
        var (j, a, b) = await Joined();
        var (k, c) = (await NewRecording(One), await NewRecording(One));

        await Assert.ThrowsAsync<InvalidOperationException>(() => Joins().Add(One, k, [c, a], default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Joins().Add(One, k, [c, c], default));

        Assert.Empty(await Joins().PartsOf(One, k, default));
        Assert.Null(await Joins().JoinedOf(One, c, default));
        Assert.Equal([a, b], await Joins().PartsOf(One, j, default));
    }

    [Fact]
    public async Task Another_tenant_sees_and_changes_nothing()
    {
        var (j, a, b) = await Joined();
        var (own, free) = (await NewRecording(Two), await NewRecording(One));

        Assert.Empty(await Joins().PartsOf(Two, j, default));
        Assert.Null(await Joins().JoinedOf(Two, a, default));
        Assert.Empty(await Joins().AllParts(Two, default));
        Assert.Empty(await Joins().JoinedCounts(Two, default));
        await Joins().Remove(Two, j, default);
        await Assert.ThrowsAsync<InvalidOperationException>(() => Joins().Add(Two, own, [free], default));

        Assert.Equal([a, b], await Joins().PartsOf(One, j, default));
        Assert.Null(await Joins().JoinedOf(One, free, default));
    }
}

public sealed class InMemoryRecordingJoinsTests : RecordingJoinsContract
{
    private readonly HashSet<(TenantId, Guid)> recordings = [];
    private readonly InMemoryRecordingJoins joins;

    public InMemoryRecordingJoinsTests() => joins = new((tenant, id) => recordings.Contains((tenant, id)));

    protected override IRecordingJoins Joins() => joins;

    protected override Task<Guid> NewRecording(TenantId tenant)
    {
        var id = Guid.NewGuid();
        recordings.Add((tenant, id));
        return Task.FromResult(id);
    }

    protected override Task DeleteRecording(TenantId tenant, Guid id)
    {
        recordings.Remove((tenant, id));
        joins.RecordingDeleted(id);
        return Task.CompletedTask;
    }

    protected override Task<bool> Exists(TenantId tenant, Guid id) => Task.FromResult(recordings.Contains((tenant, id)));
}

[Trait("Backend", "Postgres")]
public sealed class PostgresRecordingJoinsTests(PostgresTests.Server server) : RecordingJoinsContract, IClassFixture<PostgresTests.Server>, IAsyncLifetime
{
    private readonly List<TatlDbContext> contexts = [];
    private string connectionString = "";

    public async Task InitializeAsync()
    {
        connectionString = await server.CreateDatabase();
        await NewDb().Database.MigrateAsync();
    }

    public async Task DisposeAsync()
    {
        foreach (var db in contexts) await db.DisposeAsync();
    }

    private TatlDbContext NewDb()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, connectionString);
        var db = new TatlDbContext(builder.Options);
        contexts.Add(db);
        return db;
    }

    protected override IRecordingJoins Joins() => new PostgresRecordingJoins(NewDb());

    protected override async Task<Guid> NewRecording(TenantId tenant)
    {
        var recording = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "", [], [], "",
            RecordingState.Done, null);
        await new PostgresRecordingRepository(NewDb()).Add(recording, default);
        return recording.Id;
    }

    protected override async Task DeleteRecording(TenantId tenant, Guid id) =>
        Assert.True(await new PostgresRecordingRepository(NewDb()).Delete(tenant, id, default));

    protected override async Task<bool> Exists(TenantId tenant, Guid id) =>
        await new PostgresRecordingRepository(NewDb()).Get(tenant, id, default) is not null;
}
