using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters.Tests;

[Trait("Backend", "Postgres")]
public sealed class PostgresUserStoreTests(PostgresTests.Server server) : IClassFixture<PostgresTests.Server>, IAsyncLifetime
{
    private static readonly DateTimeOffset Now = new(2026, 12, 23, 10, 0, 0, TimeSpan.Zero);

    private readonly List<TatlDbContext> contexts = [];
    private string connectionString = "";

    public async Task InitializeAsync()
    {
        connectionString = await server.CreateDatabase();
        await Context().Database.MigrateAsync();
    }

    public async Task DisposeAsync()
    {
        foreach (var context in contexts)
        {
            await context.DisposeAsync();
        }
    }

    private TatlDbContext Context()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, connectionString);
        var context = new TatlDbContext(builder.Options);
        contexts.Add(context);
        return context;
    }

    private PostgresUserStore Store() => new(Context());

    private static AppUser User(string id, UserRole role = UserRole.User, UserStatus status = UserStatus.Active) =>
        new("github", id, "login-" + id, "Name " + id, role, status, Now);

    [Fact]
    public async Task Add_get_list_and_set_names()
    {
        var store = Store();
        Assert.Null(await store.Get("github", "1", default));

        await store.Add(User("2") with { CreatedAt = Now.AddMinutes(1).ToOffset(TimeSpan.FromHours(1)) }, default);
        await store.Add(User("1", UserRole.Admin), default);

        Assert.Equal(User("1", UserRole.Admin), await store.Get("github", "1", default));
        Assert.Null(await store.Get("entra", "1", default));
        Assert.Equal(["1", "2"], (await store.List(default)).Select(u => u.UserId));

        await store.SetNames("github", "1", "renamed", null, default);
        Assert.Equal(User("1", UserRole.Admin) with { Login = "renamed", DisplayName = null }, await store.Get("github", "1", default));
    }

    [Theory]
    [InlineData(UserStatus.Requested)]
    [InlineData(UserStatus.Declined)]
    [InlineData(UserStatus.Blocked)]
    public async Task Add_activates_a_row_with_the_given_role(UserStatus status)
    {
        var store = Store();
        await store.Seed([User("1", UserRole.Admin, status)], default);

        await store.Add(User("1") with { Login = null, DisplayName = null, CreatedAt = Now.AddDays(1) }, default);

        Assert.Equal(User("1"), await store.Get("github", "1", default));
    }

    [Fact]
    public async Task Add_leaves_an_active_row()
    {
        var store = Store();
        await store.Add(User("1", UserRole.Admin), default);

        await store.Add(User("1") with { Login = "other" }, default);

        Assert.Equal(User("1", UserRole.Admin), await store.Get("github", "1", default));
    }

    [Fact]
    public async Task A_second_request_changes_nothing()
    {
        var store = Store();
        Assert.True(await store.Request(User("1", UserRole.Admin), 5, default));
        var stored = await store.Get("github", "1", default);
        Assert.Equal(User("1", status: UserStatus.Requested), stored);

        Assert.True(await store.Request(User("1") with { Login = "other", CreatedAt = Now.AddDays(1) }, 5, default));

        Assert.Equal(stored, Assert.Single(await store.List(default)));
    }

    [Theory]
    [InlineData(UserStatus.Active)]
    [InlineData(UserStatus.Blocked)]
    [InlineData(UserStatus.Declined)]
    public async Task A_request_has_no_effect_on_a_row_that_exists(UserStatus status)
    {
        var store = Store();
        await store.Add(User("1", status: status), default);

        Assert.True(await store.Request(User("1"), 0, default));

        Assert.Equal(User("1", status: status), await store.Get("github", "1", default));
    }

    [Fact]
    public async Task Requests_stop_at_the_limit_of_open_requests()
    {
        var store = Store();
        await store.Add(User("active"), default);
        Assert.True(await store.Request(User("1"), 2, default));
        Assert.True(await store.Request(User("2"), 2, default));

        Assert.False(await store.Request(User("3"), 2, default));
        Assert.Null(await store.Get("github", "3", default));
        Assert.True(await store.Request(User("2"), 2, default)); // the row exists

        await store.SetStatus("github", "1", UserStatus.Declined, default);
        Assert.True(await store.Request(User("3"), 2, default));
    }

    [Fact]
    public async Task Requests_at_the_same_time_keep_the_limit()
    {
        var results = await AtTheSameTime(s => s.Request(User("1"), 1, default), s => s.Request(User("2"), 1, default));

        Assert.Single(results, true);
        Assert.Single(await Store().List(default));
    }

    [Fact]
    public async Task The_last_active_admin_keeps_the_role_and_the_status()
    {
        var store = Store();
        await store.Add(User("1", UserRole.Admin), default);
        await store.Add(User("2", UserRole.Admin, UserStatus.Blocked), default); // does not count
        await store.Add(User("3"), default);

        Assert.Equal(UserChange.LastAdmin, await store.SetRole("github", "1", UserRole.User, default));
        foreach (var status in new[] { UserStatus.Blocked, UserStatus.Declined, UserStatus.Requested })
        {
            Assert.Equal(UserChange.LastAdmin, await store.SetStatus("github", "1", status, default));
        }

        Assert.Equal(UserChange.NotFound, await store.Remove("github", "1", default));
        Assert.Equal(User("1", UserRole.Admin), await store.Get("github", "1", default));

        // A change that keeps an active admin is allowed.
        Assert.Equal(UserChange.Done, await store.SetRole("github", "1", UserRole.Admin, default));
        Assert.Equal(UserChange.Done, await store.SetStatus("github", "1", UserStatus.Active, default));
        Assert.Equal(UserChange.Done, await store.SetRole("github", "3", UserRole.Admin, default));
        Assert.Equal(UserChange.Done, await store.SetStatus("github", "1", UserStatus.Blocked, default));
        Assert.Equal(User("1", UserRole.Admin, UserStatus.Blocked), await store.Get("github", "1", default));
    }

    [Fact]
    public async Task A_change_of_an_unknown_user_is_not_found()
    {
        var store = Store();

        Assert.Equal(UserChange.NotFound, await store.SetRole("github", "1", UserRole.Admin, default));
        Assert.Equal(UserChange.NotFound, await store.SetStatus("github", "1", UserStatus.Blocked, default));
        Assert.Equal(UserChange.NotFound, await store.Remove("github", "1", default));
    }

    [Theory]
    [InlineData(UserStatus.Blocked, UserChange.Done)]
    [InlineData(UserStatus.Declined, UserChange.Done)]
    [InlineData(UserStatus.Active, UserChange.NotFound)]
    [InlineData(UserStatus.Requested, UserChange.NotFound)]
    public async Task Remove_takes_only_a_blocked_or_declined_row(UserStatus status, UserChange expected)
    {
        var store = Store();
        await store.Add(User("1", status: status), default);

        Assert.Equal(expected, await store.Remove("github", "1", default));

        Assert.Equal(expected == UserChange.Done, await store.Get("github", "1", default) is null);
    }

    [Fact]
    public async Task A_removed_user_can_be_added_again()
    {
        var store = Store();
        await store.Add(User("1", status: UserStatus.Blocked), default);
        await store.Remove("github", "1", default);

        await store.Add(User("1"), default);

        Assert.Equal(User("1"), await store.Get("github", "1", default));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Two_admins_who_demote_or_block_each_other_at_the_same_time_leave_one(bool byStatus)
    {
        await Store().Seed([User("1", UserRole.Admin), User("2", UserRole.Admin)], default);
        Func<PostgresUserStore, Task<UserChange>> Drop(string id) => byStatus
            ? s => s.SetStatus("github", id, UserStatus.Blocked, default)
            : s => s.SetRole("github", id, UserRole.User, default);

        var results = await AtTheSameTime(Drop("2"), Drop("1"));

        Assert.Equal([UserChange.Done, UserChange.LastAdmin], results.Order());
        Assert.Single(await Store().List(default), u => u is { Role: UserRole.Admin, Status: UserStatus.Active });
    }

    [Fact]
    public async Task Seed_fills_only_a_table_without_people()
    {
        var store = Store();
        Assert.Equal(2, await store.Seed([User("1", UserRole.Admin), User("2")], default));

        Assert.Equal(0, await store.Seed([User("3", UserRole.Admin)], default));

        Assert.Equal(["1", "2"], (await store.List(default)).Select(u => u.UserId));
    }

    [Fact]
    public async Task Seed_ignores_access_requests_and_makes_a_listed_requester_active()
    {
        var store = Store();
        await store.Request(User("2"), 50, default);
        await store.Request(User("9"), 50, default);

        Assert.Equal(2, await store.Seed([User("1", UserRole.Admin), User("2") with { Login = null, DisplayName = null }], default));

        Assert.Equal(User("1", UserRole.Admin), await store.Get("github", "1", default));
        Assert.Equal(User("2"), await store.Get("github", "2", default));
        Assert.Equal(UserStatus.Requested, (await store.Get("github", "9", default))!.Status);
    }

    [Fact]
    public async Task Seed_does_not_touch_a_table_with_a_blocked_person()
    {
        var store = Store();
        await store.Seed([User("1", UserRole.Admin, UserStatus.Blocked)], default);

        Assert.Equal(0, await store.Seed([User("2", UserRole.Admin)], default));

        Assert.Equal(["1"], (await store.List(default)).Select(u => u.UserId));
    }

    [Fact]
    public async Task Seeds_at_the_same_time_fill_the_table_once()
    {
        var results = await AtTheSameTime(s => s.Seed([User("1")], default), s => s.Seed([User("2")], default));

        Assert.Equal([0, 1], results.Order());
        Assert.Single(await Store().List(default));
    }

    /// <summary>
    /// Holds a lock that lets the calls read but not write, until both calls wait on the database.
    /// A store that checks before it locks has then checked twice on the old rows.
    /// </summary>
    private async Task<T[]> AtTheSameTime<T>(Func<PostgresUserStore, Task<T>> first, Func<PostgresUserStore, Task<T>> second)
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var gate = await connection.BeginTransactionAsync();
        await using (var hold = new NpgsqlCommand("LOCK TABLE users IN SHARE MODE", connection, gate))
        {
            await hold.ExecuteNonQueryAsync();
        }

        var calls = Task.WhenAll(first(Store()), second(Store()));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var watcher = new NpgsqlConnection(connectionString);
        await watcher.OpenAsync();
        await using var waiting = new NpgsqlCommand("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'", watcher);
        while ((long)(await waiting.ExecuteScalarAsync(timeout.Token))! < 2)
        {
            await Task.Delay(20, timeout.Token);
        }

        await gate.CommitAsync();
        return await calls;
    }
}
