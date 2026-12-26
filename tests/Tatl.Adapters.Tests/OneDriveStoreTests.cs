using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters.Tests;

[Trait("Backend", "Postgres")]
public class OneDriveStoreTests(PostgresTests.Server server) : IClassFixture<PostgresTests.Server>, IAsyncLifetime
{
    private const string Token = "M.C123_first-refresh-token-0001";
    private const string Next = "M.C123_second-refresh-token-0002";
    private static readonly TenantId One = new("github", "1");
    private static readonly TenantId Two = new("github", "2");
    private static readonly DateTimeOffset Saved = new(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);
    private readonly EphemeralDataProtectionProvider protection = new();
    private readonly Lines log = new();
    private readonly List<TatlDbContext> contexts = [];
    private ILoggerFactory loggers = null!;
    private string connectionString = "";

    public async Task InitializeAsync()
    {
        loggers = LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Trace).AddProvider(log));
        connectionString = await server.CreateDatabase();
        await Context().Database.MigrateAsync();
    }

    public async Task DisposeAsync()
    {
        foreach (var context in contexts)
        {
            await context.DisposeAsync();
        }

        loggers.Dispose();
    }

    private TatlDbContext Context()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, connectionString);
        builder.UseLoggerFactory(loggers);
        contexts.Add(new TatlDbContext(builder.Options));
        return contexts[^1];
    }

    private OneDriveConnectionStore Store(IDataProtectionProvider? provider = null) =>
        new(Context(), provider ?? protection, loggers.CreateLogger<OneDriveConnectionStore>());

    private InboxEntries Entries() => new(Context());

    private async Task<Guid> AddRecording(TenantId tenant)
    {
        var id = Guid.NewGuid();
        await new PostgresRecordingRepository(Context()).Add(
            new Recording(id, tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.Done, null), default);
        return id;
    }

    private static InboxEntry Entry(Guid recordingId, string eTag = "etag-1") =>
        new(recordingId, "item-1", eTag, "2026-12-26 Meeting.md", Saved, new string('a', 64));

    [Fact]
    public async Task A_connection_is_saved_read_replaced_and_deleted()
    {
        Assert.Null(await Store().Get(One, default));
        Assert.Null(await Store().UnprotectToken(One, default));

        await Store().Save(One, "piet@example.com", Token, default);
        var first = (await Store().Get(One, default))!;
        Assert.Equal((One, "piet@example.com", (string?)null), (first.Tenant, first.Account, first.Trouble));
        Assert.InRange((DateTimeOffset.UtcNow - first.SavedAt).TotalSeconds, -5, 30);
        Assert.Equal(Token, await Store().UnprotectToken(One, default));

        Assert.True(await Store().MarkTrouble(first, "Microsoft refused the token.", default));
        Assert.Equal("Microsoft refused the token.", (await Store().Get(One, default))!.Trouble);

        Assert.True(await Store().ReplaceToken(first, Next, default));
        Assert.Equal(first, await Store().Get(One, default));
        Assert.Equal(Next, await Store().UnprotectToken(One, default));

        await Store().MarkTrouble(first, "Microsoft refused the token.", default);
        await Store().Save(One, "other@example.com", Token, default);
        var second = (await Store().Get(One, default))!;
        Assert.Equal(("other@example.com", (string?)null), (second.Account, second.Trouble));
        Assert.Equal(Token, await Store().UnprotectToken(One, default));

        await Store().Delete(One, default);
        Assert.Null(await Store().Get(One, default));
        Assert.Null(await Store().UnprotectToken(One, default));
    }

    [Fact]
    public async Task The_folder_is_empty_at_first_stays_on_a_new_sign_in_and_is_of_one_person()
    {
        await Store().Save(One, "piet@example.com", Token, default);
        await Store().Save(Two, "jan@example.com", Next, default);
        var first = (await Store().Get(One, default))!;
        Assert.Equal("", first.Folder);

        Assert.True(await Store().SetFolder(first, "Meetings/Inbox", "folder!1", default));
        await Store().Save(One, "piet@example.com", Token, default);

        Assert.Equal("Meetings/Inbox", (await Store().Get(One, default))!.Folder);
        Assert.Equal("", (await Store().Get(Two, default))!.Folder);
        Assert.False(await Store().SetFolder(first, "Late", null, default));

        var again = (await Store().Get(One, default))!;
        Assert.Equal("folder!1", again.FolderId);
        Assert.True(await Store().SetFolderId(again, "folder!2", default));
        Assert.False(await Store().SetFolderId(first, "folder!3", default));
        Assert.False(await Store().SetFolderId(again with { Folder = "Other" }, "folder!4", default));
        Assert.Equal("folder!2", (await Store().Get(One, default))!.FolderId);
    }

    [Fact]
    public async Task A_late_answer_of_an_older_sign_in_changes_nothing()
    {
        await Store().Save(One, "old@example.com", Token, default);
        var old = (await Store().Get(One, default))!;
        await Store().Delete(One, default);

        Assert.False(await Store().ReplaceToken(old, Next, default));
        Assert.False(await Store().MarkTrouble(old, "refused", default));
        Assert.Null(await Store().Get(One, default));

        await Store().Save(One, "new@example.com", Token, default);

        Assert.False(await Store().ReplaceToken(old, Next, default));
        Assert.False(await Store().MarkTrouble(old, "refused", default));
        Assert.Null((await Store().Get(One, default))!.Trouble);
        Assert.Equal(Token, await Store().UnprotectToken(One, default));
    }

    [Fact]
    public async Task Two_saves_and_two_replacements_at_the_same_time_leave_one_valid_token()
    {
        await Task.WhenAll(Store().Save(One, "piet@example.com", Token, default), Store().Save(One, "piet@example.com", Next, default));
        Assert.Contains(await Store().UnprotectToken(One, default), new[] { Token, Next });
        var connection = (await Store().Get(One, default))!;

        var replaced = await Task.WhenAll(Store().ReplaceToken(connection, "third-token", default), Store().ReplaceToken(connection, "fourth-token", default));

        Assert.Equal([true, true], replaced);
        Assert.Equal(1, await Context().OneDriveConnections.CountAsync());
        Assert.Contains(await Store().UnprotectToken(One, default), new[] { "third-token", "fourth-token" });
    }

    [Fact]
    public async Task The_token_is_not_readable_in_the_table_and_is_in_no_log()
    {
        await Store().Save(One, "piet@example.com", Token, default);
        var connection = (await Store().Get(One, default))!;
        Assert.DoesNotContain(Token, (await Context().OneDriveConnections.AsNoTracking().SingleAsync()).ProtectedToken);
        await Store().ReplaceToken(connection, Next, default);
        Assert.DoesNotContain(Next, (await Context().OneDriveConnections.AsNoTracking().SingleAsync()).ProtectedToken);
        await Store().UnprotectToken(One, default);

        Assert.Null(await Store(new EphemeralDataProtectionProvider()).UnprotectToken(One, default));

        Assert.Contains(log.All, line => line.Contains("onedrive_connections"));
        Assert.Contains(log.All, line => line.Contains("OneDrive token") && line.Contains("does not decrypt"));
        Assert.DoesNotContain(log.All, line => line.Contains(Token) || line.Contains(Next));
    }

    [Fact]
    public async Task A_person_never_reads_or_changes_a_row_of_another_person()
    {
        var recording = await AddRecording(One);
        await Store().Save(One, "piet@example.com", Token, default);
        Assert.True(await Entries().Put(One, Entry(recording), default));

        Assert.Null(await Store().Get(Two, default));
        Assert.Null(await Store().UnprotectToken(Two, default));
        Assert.Null(await Entries().Get(Two, recording, default));
        Assert.False(await Entries().Put(Two, Entry(recording, "stolen"), default));
        await Entries().Remove(Two, recording, default);
        await Store().Delete(Two, default);

        Assert.Equal(Token, await Store().UnprotectToken(One, default));
        Assert.Equal(Entry(recording), await Entries().Get(One, recording, default));

        await Store().Save(Two, "jan@example.com", Next, default);
        var copied = (await Context().OneDriveConnections.AsNoTracking().SingleAsync(r => r.UserId == "1")).ProtectedToken;
        await Context().OneDriveConnections.Where(r => r.UserId == "2").ExecuteUpdateAsync(u => u.SetProperty(r => r.ProtectedToken, copied));
        Assert.Null(await Store().UnprotectToken(Two, default));
    }

    [Fact]
    public async Task An_inbox_entry_is_saved_read_replaced_and_removed()
    {
        var recording = await AddRecording(One);
        Assert.Null(await Entries().Get(One, recording, default));

        Assert.True(await Entries().Put(One, Entry(recording), default));
        Assert.True(await Entries().Put(One, Entry(recording, "etag-2") with { SavedAt = Saved.ToOffset(TimeSpan.FromHours(2)) }, default));

        Assert.Equal(Entry(recording, "etag-2"), await Entries().Get(One, recording, default));
        Assert.Equal(1, await Context().InboxNotes.CountAsync());

        await Entries().Remove(One, recording, default);
        Assert.Null(await Entries().Get(One, recording, default));
    }

    [Theory]
    [InlineData(null, SaveOutcome.Replaced)]
    [InlineData("items/folder!1", SaveOutcome.ChangedInInbox)]
    public async Task A_write_that_is_not_confirmed_is_kept_until_the_note_is_stored(string? folder, SaveOutcome outcome)
    {
        var recording = await AddRecording(One);
        var sent = Entry(recording) with { ItemId = "", Unconfirmed = new InboxWrite(folder, "2026-12-26 Meeting.md", new string('b', 64), outcome) };

        Assert.True(await Entries().Put(One, sent, default));
        Assert.Equal(sent, await Entries().Get(One, recording, default));
        Assert.False(sent.Confirmed);

        Assert.True(await Entries().Put(One, Entry(recording), default));
        Assert.Equal(Entry(recording), await Entries().Get(One, recording, default));
    }

    [Fact]
    public async Task An_entry_for_a_recording_that_is_gone_is_not_stored()
    {
        var recording = await AddRecording(One);
        await new PostgresRecordingRepository(Context()).Delete(One, recording, default);

        Assert.False(await Entries().Put(One, Entry(recording), default));
        Assert.Equal(0, await Context().InboxNotes.CountAsync());
    }

    [Fact]
    public async Task The_delete_of_a_recording_removes_its_entry_only()
    {
        var gone = await AddRecording(One);
        var kept = await AddRecording(One);
        await Entries().Put(One, Entry(gone), default);
        await Entries().Put(One, Entry(kept), default);

        await new PostgresRecordingRepository(Context()).Delete(One, gone, default);

        Assert.Equal([kept], await Context().InboxNotes.Select(r => r.RecordingId).ToListAsync());
    }

    [Fact]
    public async Task The_clear_of_a_person_removes_the_connection_and_the_entries()
    {
        foreach (var tenant in new[] { One, Two })
        {
            await Store().Save(tenant, "a@example.com", Token, default);
            await Entries().Put(tenant, Entry(await AddRecording(tenant)), default);
        }

        await new PostgresUserData(Context()).DeleteRows(One, default);

        Assert.Equal(["2"], await Context().OneDriveConnections.Select(r => r.UserId).ToListAsync());
        Assert.Equal(["2"], await Context().InboxNotes.Select(r => r.UserId).ToListAsync());
    }

    [Fact]
    public async Task A_database_that_cannot_be_reached_throws()
    {
        connectionString = "Host=127.0.0.1;Port=1;Database=tatl;Username=u;Password=p;Timeout=2";
        var connection = new OneDriveConnection(One, "a@example.com", Saved, null);

        await Assert.ThrowsAnyAsync<Exception>(() => Store().Save(One, "a@example.com", Token, default));
        await Assert.ThrowsAnyAsync<Exception>(() => Store().Get(One, default));
        await Assert.ThrowsAnyAsync<Exception>(() => Store().ReplaceToken(connection, Next, default));
        await Assert.ThrowsAnyAsync<Exception>(() => Entries().Put(One, Entry(Guid.NewGuid()), default));

        Assert.DoesNotContain(log.All, line => line.Contains(Token) || line.Contains(Next));
    }

    private sealed class Lines : ILoggerProvider, ILogger
    {
        private readonly System.Collections.Concurrent.ConcurrentQueue<string> lines = new();
        public IEnumerable<string> All => lines;
        public ILogger CreateLogger(string categoryName) => this;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            lines.Enqueue(formatter(state, exception) + exception);
        public void Dispose()
        {
        }
    }
}
