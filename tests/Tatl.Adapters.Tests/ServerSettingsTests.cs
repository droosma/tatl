using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging;
using Npgsql;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters.Tests;

[Trait("Backend", "Postgres")]
public class ServerSettingsTests(PostgresTests.Server server) : IClassFixture<PostgresTests.Server>, IAsyncLifetime
{
    private static readonly TimeSpan Day = TimeSpan.FromHours(24);
    private readonly Clock clock = new();
    private readonly Messages log = new();
    private readonly EphemeralDataProtectionProvider protection = new();
    private string connectionString = "";
    private TatlDbContext db = null!;

    public async Task InitializeAsync()
    {
        connectionString = await server.CreateDatabase();
        db = Context();
        await db.Database.MigrateAsync();
    }

    public async Task DisposeAsync() => await db.DisposeAsync();

    private TatlDbContext Context()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, connectionString);
        return new TatlDbContext(builder.Options);
    }

    private PostgresServerSettings Settings(IDataProtectionProvider? provider = null) => new(db, provider ?? protection, log, clock);

    [Fact]
    public async Task Save_replaces_the_given_names_and_keeps_the_others()
    {
        await Settings().Save(new Dictionary<string, string> { [ServerSettingNames.PublicHost] = "old.example.com", [ServerSettingNames.GitHubClientId] = "id" }, default);
        await Settings().Save(new Dictionary<string, string> { [ServerSettingNames.PublicHost] = "tatl.example.com" }, default);

        Assert.Equal(new Dictionary<string, string> { [ServerSettingNames.PublicHost] = "tatl.example.com", [ServerSettingNames.GitHubClientId] = "id" },
            await Settings().Load(default));
    }

    [Fact]
    public async Task Save_refuses_a_name_that_is_not_a_server_setting_and_stores_nothing()
    {
        var error = await Assert.ThrowsAsync<ArgumentException>(() => Settings().Save(
            new Dictionary<string, string> { [ServerSettingNames.GitHubClientId] = "id", ["Auth:FakeLogin:Enabled"] = "true" }, default));

        Assert.Contains("Auth:FakeLogin:Enabled", error.Message);
        Assert.Empty(await Settings().Load(default));
    }

    [Fact]
    public async Task The_secret_is_not_readable_in_the_table()
    {
        await Settings().Save(new Dictionary<string, string> { [ServerSettingNames.GitHubClientSecret] = "very-secret-value" }, default);

        var row = await db.ServerSettings.AsNoTracking().SingleAsync();
        Assert.True(row.Protected);
        Assert.DoesNotContain("very-secret-value", row.Value);
        Assert.Equal("very-secret-value", (await Settings().Load(default))[ServerSettingNames.GitHubClientSecret]);
    }

    [Fact]
    public async Task A_secret_that_does_not_decrypt_is_left_out_and_the_log_names_the_setting()
    {
        await Settings().Save(new Dictionary<string, string> { [ServerSettingNames.GitHubClientSecret] = "very-secret-value", [ServerSettingNames.GitHubClientId] = "id" }, default);

        var values = await Settings(new EphemeralDataProtectionProvider()).Load(default);

        Assert.Equal([ServerSettingNames.GitHubClientId], values.Keys);
        var message = Assert.Single(log.Lines);
        Assert.Contains(ServerSettingNames.GitHubClientSecret, message);
        Assert.DoesNotContain("very-secret-value", message);
    }

    [Fact]
    public async Task Without_a_key_the_setup_is_closed()
    {
        Assert.Equal(new SetupState(false, null, null), await Settings().Setup(default));
        Assert.Equal(SetupKeyResult.Closed, await Settings().CheckKey("AAAA-BBBB-CCCC-DDDD", default));
    }

    [Fact]
    public async Task A_new_key_is_readable_once_and_stored_as_a_hash()
    {
        var key = await Settings().NewKey(Day, default);

        Assert.Matches("^([A-HJ-NP-Z2-9]{4}-){3}[A-HJ-NP-Z2-9]{4}$", key);
        var row = await db.SetupStates.AsNoTracking().SingleAsync();
        Assert.Matches("^[0-9A-F]{64}$", row.KeyHash);
        Assert.DoesNotContain(key.Replace("-", ""), row.KeyHash);
        var state = await Settings().Setup(default);
        Assert.False(state.Done);
        Assert.Equal("1", state.Epoch);
        Assert.Equal(clock.Now + Day, state.KeyExpiresAt);
    }

    [Fact]
    public async Task The_key_is_right_also_without_dashes_and_in_small_letters()
    {
        var key = await Settings().NewKey(Day, default);

        Assert.Equal(SetupKeyResult.Ok, await Settings().CheckKey(key, default));
        Assert.Equal(SetupKeyResult.Ok, await Settings().CheckKey($" {key.Replace("-", "").ToLowerInvariant()} ", default));
    }

    [Theory]
    [InlineData("")]
    [InlineData("AAAA-AAAA-AAAA-AAAA")]
    [InlineData("not a key")]
    public async Task Another_text_is_a_wrong_key(string typed)
    {
        await Settings().NewKey(Day, default);

        Assert.Equal(SetupKeyResult.Wrong, await Settings().CheckKey(typed, default));
    }

    [Fact]
    public async Task A_key_that_is_too_old_is_expired()
    {
        var key = await Settings().NewKey(Day, default);
        clock.Now += Day;

        Assert.Equal(SetupKeyResult.Expired, await Settings().CheckKey(key, default));
    }

    [Fact]
    public async Task A_new_key_makes_the_old_one_invalid()
    {
        var old = await Settings().NewKey(Day, default);
        var key = await Settings().NewKey(Day, default);

        Assert.Equal(SetupKeyResult.Wrong, await Settings().CheckKey(old, default));
        Assert.Equal(SetupKeyResult.Ok, await Settings().CheckKey(key, default));
        Assert.Equal("2", (await Settings().Setup(default)).Epoch);
    }

    [Fact]
    public async Task The_end_of_the_setup_removes_the_key_and_a_new_key_opens_it_again()
    {
        var key = await Settings().NewKey(Day, default);

        var admin = new AppUser("github", "1", "one", null, UserRole.Admin, UserStatus.Active, clock.GetUtcNow());
        Assert.True(await Settings().FinishSetup(admin, "1", default));

        Assert.Equal(SetupKeyResult.Closed, await Settings().CheckKey(key, default));
        Assert.Equal(new SetupState(true, "2", null), await Settings().Setup(default));
        Assert.Null((await db.SetupStates.AsNoTracking().SingleAsync()).KeyHash);

        await Settings().NewKey(Day, default);
        Assert.False((await Settings().Setup(default)).Done);
        Assert.Equal("3", (await Settings().Setup(default)).Epoch);
        Assert.Equal(SetupKeyResult.Wrong, await Settings().CheckKey(key, default));
    }

    [Fact]
    public async Task The_finish_makes_the_admin_one_time_and_only_for_the_epoch_of_the_setup()
    {
        var admin = new AppUser("github", "1", "one", null, UserRole.Admin, UserStatus.Active, clock.GetUtcNow());
        await Settings().NewKey(Day, default);

        Assert.False(await Settings().FinishSetup(admin, "0", default));
        Assert.True(await Settings().FinishSetup(admin, "1", default));
        Assert.False(await Settings().FinishSetup(admin with { UserId = "2" }, "1", default));

        Assert.Equal(new SetupState(true, "2", null), await Settings().Setup(default));
        var row = Assert.Single(await db.Users.AsNoTracking().ToListAsync());
        Assert.Equal(("1", UserRole.Admin, UserStatus.Active), (row.UserId, row.Role, row.Status));
    }

    [Fact]
    public async Task A_database_that_cannot_be_read_throws_and_never_answers_ok()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, "Host=127.0.0.1;Port=1;Database=tatl;Username=u;Password=p;Timeout=2");
        await using var unreachable = new TatlDbContext(builder.Options);
        var settings = new PostgresServerSettings(unreachable, protection, log);

        await Assert.ThrowsAnyAsync<Exception>(() => settings.Setup(default));
        await Assert.ThrowsAnyAsync<Exception>(() => settings.CheckKey("AAAA-BBBB-CCCC-DDDD", default));
    }

    [Fact]
    public async Task The_migration_keeps_the_data_and_the_tables_of_the_old_release()
    {
        connectionString = await server.CreateDatabase();
        await using var old = Context();
        var previous = old.Database.GetMigrations().TakeWhile(m => !m.EndsWith("_ServerSettings", StringComparison.Ordinal)).Last();
        await old.GetService<IMigrator>().MigrateAsync(previous);
        await old.Database.ExecuteSqlRawAsync("INSERT INTO worker_heartbeats (worker, seen_at) VALUES ('w', now())");
        var before = await Columns();

        await old.GetService<IMigrator>().MigrateAsync(old.Database.GetMigrations().Single(m => m.EndsWith("_ServerSettings", StringComparison.Ordinal)));

        var after = await Columns();
        Assert.Empty(before.Except(after));
        Assert.All(after.Except(before), column => Assert.Matches("^(server_settings|setup_state)\\.", column));
        Assert.Equal("w", (await old.WorkerHeartbeats.SingleAsync()).Worker);
    }

    private async Task<List<string>> Columns()
    {
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand(
            "SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') FROM information_schema.columns WHERE table_schema = 'public'", connection);
        await using var reader = await command.ExecuteReaderAsync();
        var columns = new List<string>();
        while (await reader.ReadAsync())
        {
            columns.Add(reader.GetString(0));
        }

        return columns;
    }

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = new(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private sealed class Messages : ILogger<PostgresServerSettings>
    {
        public List<string> Lines { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception) + exception);
    }
}
