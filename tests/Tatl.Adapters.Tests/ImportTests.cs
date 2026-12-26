using Microsoft.EntityFrameworkCore;
using Npgsql;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters.Tests;

[Trait("Backend", "Postgres")]
public class ImportTests(PostgresTests.Server server) : IClassFixture<PostgresTests.Server>, IAsyncLifetime
{
    private static readonly TenantId One = new("github", "1");
    private static readonly TenantId Two = new("github", "2");
    private static readonly DateTimeOffset Uploaded = new(2026, 1, 2, 10, 0, 0, TimeSpan.FromHours(2));
    private static readonly Dictionary<Guid, Guid> NoTypes = [];

    private static readonly TypeSeed Seed = new("Meeting", "the seed", "Summarizing");

    private string connectionString = "";
    private TatlDbContext db = null!;
    private PostgresImport import = null!;

    public async Task InitializeAsync()
    {
        connectionString = await server.CreateDatabase();
        db = Context();
        await db.Database.MigrateAsync();
        import = new PostgresImport(db);
    }

    public async Task DisposeAsync() => await db.DisposeAsync();

    private TatlDbContext Context()
    {
        var builder = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(builder, connectionString);
        return new TatlDbContext(builder.Options);
    }

    private static ExportedRecording Exported(RecordingState state = RecordingState.Done, Guid? id = null, Guid? typeId = null) =>
        new(ExportFormat.Current, id ?? Guid.NewGuid(), "Weekly", Uploaded, Uploaded.AddHours(-1), ["Ann"], ["team"], "nl-NL", state,
            "speech-auth", 0.5, true, typeId, Uploaded.AddDays(1), "weekly.m4a", "audio/mp4", 3,
            [new RecordingPart(2, "a.m4a", "audio/mp4", 1, 1), new RecordingPart(1, "b.m4a", "audio/mp4", 2, 2)],
            [new ExportedStep("convert", "f1", "audio.wav", Uploaded), new ExportedStep("transcribe", "f2", "transcript.raw.txt", Uploaded)],
            [], []);

    private async Task<Recording?> Get(TenantId tenant, Guid id) => await new PostgresRecordingRepository(db).Get(tenant, id, default);

    private async Task<(int Recordings, int Parts, int Steps, int Jobs)> Rows() =>
        (await db.Recordings.CountAsync(), await db.RecordingParts.CountAsync(), await db.StepRecords.CountAsync(), await db.PipelineJobs.CountAsync());

    [Fact]
    public async Task Add_stores_the_recording_with_its_parts_and_step_records()
    {
        var file = Exported();

        Assert.Equal(file.Id, await import.TargetId(One, file.Id, default));
        Assert.Equal(ImportOutcome.Added, await import.Add(One, file.Id, file, NoTypes, default));

        var stored = (await Get(One, file.Id))!;
        Assert.Equal(("Weekly", "weekly.m4a", Uploaded, "speech-auth"), (stored.Title, stored.FileName, stored.UploadedAt, stored.FailureReason));
        Assert.Equal(Uploaded.AddDays(1), stored.ProcessedAt);
        Assert.Equal([2, 1], (await new PostgresRecordingRepository(db).Parts(One, file.Id, default)).Select(p => p.Number));
        Assert.Equal("f2", (await new PostgresStepStore(db).Get(One, file.Id, "transcribe", default))!.Fingerprint);
    }

    [Fact]
    public async Task A_second_add_changes_nothing()
    {
        var file = Exported();
        await import.Add(One, file.Id, file, NoTypes, default);
        await new PostgresRecordingRepository(db).UpdateMetadata(One, file.Id, new RecordingPatch(null, false, "Renamed", null, null, null), default);

        var target = await import.TargetId(One, file.Id, default);

        Assert.Equal(file.Id, target);
        Assert.Equal(ImportOutcome.AlreadyThere, await import.Add(One, target, file with { State = RecordingState.Queued }, NoTypes, default));
        Assert.Equal("Renamed", (await Get(One, file.Id))!.Title);
        Assert.Equal((1, 2, 2, 0), await Rows());
    }

    [Fact]
    public async Task Two_adds_at_the_same_time_give_one_recording()
    {
        var file = Exported();
        await using var other = Context();

        var outcomes = await Task.WhenAll(
            import.Add(One, file.Id, file, NoTypes, default),
            new PostgresImport(other).Add(One, file.Id, file, NoTypes, default));

        Assert.Equal([ImportOutcome.Added, ImportOutcome.AlreadyThere], outcomes.Order());
        Assert.Equal((1, 2, 2, 0), await Rows());
    }

    [Fact]
    public async Task The_id_of_another_person_gives_a_new_id_and_leaves_their_recording()
    {
        var file = Exported();
        await import.Add(Two, file.Id, file with { Title = "Theirs" }, NoTypes, default);

        Assert.Equal(ImportOutcome.Refused, await import.Add(One, file.Id, file, NoTypes, default));
        var target = await import.TargetId(One, file.Id, default);
        Assert.NotEqual(file.Id, target);
        Assert.Equal(ImportOutcome.Added, await import.Add(One, target, file, NoTypes, default));
        Assert.Equal(target, await import.TargetId(One, file.Id, default));
        Assert.Equal(ImportOutcome.AlreadyThere, await import.Add(One, target, file, NoTypes, default));
        Assert.Equal("Theirs", (await Get(Two, file.Id))!.Title);
        Assert.Null(await Get(One, file.Id));

        await new PostgresRecordingRepository(db).Delete(Two, file.Id, default);
        Assert.Equal(target, await import.TargetId(One, file.Id, default));
    }

    [Theory]
    [InlineData(RecordingState.Done, RecordingState.Done, 0)]
    [InlineData(RecordingState.Failed, RecordingState.Failed, 0)]
    [InlineData(RecordingState.BlockedAuth, RecordingState.BlockedAuth, 0)]
    [InlineData(RecordingState.AwaitingDetails, RecordingState.AwaitingDetails, 0)]
    [InlineData(RecordingState.AwaitingType, RecordingState.AwaitingType, 0)]
    [InlineData(RecordingState.AwaitingSpeakers, RecordingState.AwaitingSpeakers, 0)]
    [InlineData(RecordingState.AwaitingAnswers, RecordingState.AwaitingAnswers, 0)]
    [InlineData(RecordingState.Uploaded, RecordingState.Queued, 1)]
    [InlineData(RecordingState.Queued, RecordingState.Queued, 1)]
    [InlineData(RecordingState.Converting, RecordingState.Queued, 1)]
    [InlineData(RecordingState.Transcribing, RecordingState.Queued, 1)]
    [InlineData(RecordingState.Correcting, RecordingState.Queued, 1)]
    [InlineData(RecordingState.Writing, RecordingState.Queued, 1)]
    [InlineData(RecordingState.Finalizing, RecordingState.Queued, 1)]
    [InlineData(RecordingState.BlockedQuota, RecordingState.Queued, 1)]
    public async Task Each_state_rests_or_queues(RecordingState from, RecordingState to, int jobs)
    {
        var file = Exported(from);

        await import.Add(One, file.Id, file, NoTypes, default);

        var stored = (await Get(One, file.Id))!;
        Assert.Equal(to, stored.State);
        Assert.Equal(jobs == 0 ? "speech-auth" : null, stored.FailureReason);
        Assert.Equal(jobs, await db.PipelineJobs.CountAsync(j => j.RecordingId == file.Id && j.Status == "Pending"));
    }

    [Fact]
    public async Task An_unfinished_part_gives_no_job()
    {
        var file = Exported(RecordingState.Uploaded) with { Parts = [new RecordingPart(1, "a.m4a", "audio/mp4", 1, 1, Uploaded: false)] };

        await import.Add(One, file.Id, file, NoTypes, default);

        Assert.Equal(RecordingState.Uploaded, (await Get(One, file.Id))!.State);
        Assert.Equal(0, await db.PipelineJobs.CountAsync());
    }

    [Fact]
    public async Task An_error_on_the_last_insert_leaves_no_row()
    {
        await db.Database.ExecuteSqlRawAsync("""
            CREATE FUNCTION fail() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''no job''; END';
            CREATE TRIGGER fail BEFORE INSERT ON pipeline_jobs FOR EACH ROW EXECUTE FUNCTION fail();
            """);
        var file = Exported(RecordingState.Queued);

        await Assert.ThrowsAsync<PostgresException>(() => import.Add(One, file.Id, file, NoTypes, default));

        Assert.Equal((0, 0, 0, 0), await Rows());
        var next = Exported();
        Assert.Equal(ImportOutcome.Added, await import.Add(One, next.Id, next, NoTypes, default));
        Assert.Equal((1, 2, 2, 0), await Rows());
    }

    [Fact]
    public async Task A_repeated_part_or_step_is_refused()
    {
        var file = Exported();

        Assert.Equal(ImportOutcome.Refused, await import.Add(One, file.Id, file with { Parts = [file.Parts[0], file.Parts[0]] }, NoTypes, default));
        Assert.Equal(ImportOutcome.Refused, await import.Add(One, file.Id, file with { Steps = [file.Steps[0], file.Steps[0]] }, NoTypes, default));

        Assert.Equal((0, 0, 0, 0), await Rows());
    }

    private static ExportedType Type(string name, string instructions, string? statusLine = null) =>
        new(Guid.NewGuid(), name, instructions, statusLine, Uploaded);

    [Fact]
    public async Task Types_are_reused_or_added_under_a_new_name_and_recordings_follow()
    {
        var types = new PostgresOutputTypeRepository(db);
        var there = await types.Add(One, "Meeting", "mine", default);
        var equal = Type("meeting", "mine");
        var other = Type("Meeting", "theirs");
        var third = Type("Meeting", "a third text");

        var first = await import.AddTypes(One, [equal, other, third], Seed, default);
        var second = await import.AddTypes(One, [equal, other, third], Seed, default);

        Assert.Equal(first, second);
        Assert.Equal(there.Id, first[equal.Id]);
        var list = await types.List(One, default);
        Assert.Equal(["Meeting", "Meeting (imported 2)", "Meeting (imported)"], list.Select(t => t.Name).Order(StringComparer.Ordinal));
        Assert.Equal("mine", list.Single(t => t.Id == there.Id).Instructions);
        Assert.Equal("theirs", list.Single(t => t.Id == first[other.Id]).Instructions);

        var deleted = Guid.NewGuid();
        var mapped = Exported(typeId: other.Id);
        var unmapped = Exported(typeId: deleted);
        await import.Add(One, mapped.Id, mapped, first, default);
        await import.Add(One, unmapped.Id, unmapped, first, default);
        Assert.Equal(first[other.Id], (await Get(One, mapped.Id))!.TypeId);
        Assert.Equal(deleted, (await Get(One, unmapped.Id))!.TypeId);
    }

    [Fact]
    public async Task Types_hold_the_limits()
    {
        var types = new PostgresOutputTypeRepository(db);
        var longest = new string('x', OutputTypeValidator.MaxName);
        await types.Add(One, longest, "mine", default);
        var renamed = Type(longest, "theirs");

        var ids = await import.AddTypes(One,
        [
            renamed,
            Type(longest + "x", "text"),
            Type("Long text", new string('x', OutputTypeValidator.MaxInstructions + 1)),
            Type("Long status", "text", new string('x', OutputTypeValidator.MaxStatusLine + 1)),
        ], Seed, default);

        Assert.Equal([renamed.Id], ids.Keys);
        var name = (await types.Get(One, ids[renamed.Id], default))!.Name;
        Assert.Equal(longest[..(OutputTypeValidator.MaxName - " (imported)".Length)] + " (imported)", name);
        Assert.Equal(2, (await types.List(One, default)).Count);
    }

    [Fact]
    public async Task A_name_is_not_cut_inside_a_surrogate_pair()
    {
        var types = new PostgresOutputTypeRepository(db);
        var cut = OutputTypeValidator.MaxName - " (imported)".Length;
        var name = new string('x', cut - 1) + "\U0001F600" + new string('x', OutputTypeValidator.MaxName - cut - 1);
        await types.Add(One, name, "mine", default);
        var renamed = Type(name, "theirs");

        var ids = await import.AddTypes(One, [renamed], Seed, default);

        Assert.Equal(new string('x', cut - 1) + " (imported)", (await types.Get(One, ids[renamed.Id], default))!.Name);
    }

    [Fact]
    public async Task Two_type_imports_at_the_same_time_add_each_type_once()
    {
        ExportedType[] list = [Type("Meeting", "one"), Type("Interview", "two")];
        await using var other = Context();
        await using var blocker = Context();
        await using var held = await blocker.Database.BeginTransactionAsync();
        await new PostgresOutputTypeRepository(blocker).Add(One, "Meeting", "never committed", default);

        var first = import.AddTypes(One, list, Seed, default);
        var second = new PostgresImport(other).AddTypes(One, list, Seed, default);
        // Both calls saw no type and now wait to insert it, so one of them gets the name conflict.
        await Blocked(2);
        await held.RollbackAsync();
        var both = await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal(both[0], both[1]);
        Assert.Equal(["Interview", "Meeting"], (await new PostgresOutputTypeRepository(db).List(One, default)).Select(t => t.Name).Order(StringComparer.Ordinal));
    }

    private Task<OutputType> Seeded(string? name = null, string? instructions = null, string? statusLine = null) =>
        new PostgresOutputTypeRepository(db).EnsureSeeded(One, name ?? Seed.Name, instructions ?? Seed.Instructions, default, statusLine ?? Seed.StatusLine);

    private async Task<(Guid, string, string, string?)[]> TypesOfOne() =>
        [.. (await new PostgresOutputTypeRepository(db).List(One, default)).OrderBy(t => t.Name, StringComparer.Ordinal).Select(t => (t.Id, t.Name, t.Instructions, t.StatusLine))];

    [Theory]
    [InlineData("Meeting", "my text", "Writing minutes")]
    [InlineData("meeting", "my text", null)]
    [InlineData("Meeting", "the seed", "Writing minutes")]
    [InlineData("Meeting", "the seed", "Summarizing")]
    public async Task An_unused_seed_takes_the_text_of_the_file_also_the_second_time(string name, string instructions, string? statusLine)
    {
        var seeded = await Seeded();
        var mine = Type(name, instructions, statusLine);

        var first = await import.AddTypes(One, [mine], Seed, default);
        var second = await import.AddTypes(One, [mine], Seed, default);

        Assert.Equal((seeded.Id, seeded.Id), (first[mine.Id], second[mine.Id]));
        Assert.Equal([(seeded.Id, name, instructions, statusLine)], await TypesOfOne());
    }

    [Theory]
    [InlineData("MEETING", null, null)]
    [InlineData(null, "edited", null)]
    [InlineData(null, null, "edited")]
    public async Task An_edited_seed_stays(string? name, string? instructions, string? statusLine)
    {
        var seeded = await Seeded(name, instructions, statusLine);
        var mine = Type("Meeting", "my text");

        var ids = await import.AddTypes(One, [mine], Seed, default);

        Assert.Equal(
            [(seeded.Id, seeded.Name, seeded.Instructions, seeded.StatusLine), (ids[mine.Id], "Meeting (imported)", "my text", null)],
            await TypesOfOne());
    }

    [Theory]
    [InlineData(RecordingState.Done)]
    [InlineData(RecordingState.Queued)]
    public async Task A_used_seed_stays(RecordingState state)
    {
        var seeded = await Seeded();
        var file = Exported(state, typeId: seeded.Id);
        await import.Add(One, file.Id, file, NoTypes, default);
        var mine = Type("Meeting", "my text");

        var ids = await import.AddTypes(One, [mine], Seed, default);

        Assert.Equal(
            [(seeded.Id, "Meeting", "the seed", "Summarizing"), (ids[mine.Id], "Meeting (imported)", "my text", null)],
            await TypesOfOne());
    }

    [Fact]
    public async Task The_seed_and_the_recording_of_another_person_do_not_count()
    {
        var seeded = await Seeded();
        var theirs = await new PostgresOutputTypeRepository(db).EnsureSeeded(Two, Seed.Name, Seed.Instructions, default, Seed.StatusLine);
        var file = Exported(typeId: seeded.Id);
        await import.Add(Two, file.Id, file, NoTypes, default);
        var mine = Type("Meeting", "my text");

        await import.AddTypes(One, [mine], Seed, default);

        Assert.Equal([(seeded.Id, "Meeting", "my text", null)], await TypesOfOne());
        Assert.Equal("the seed", (await new PostgresOutputTypeRepository(db).Get(Two, theirs.Id, default))!.Instructions);
    }

    [Fact]
    public async Task Two_file_types_with_the_name_of_the_seed_give_two_types()
    {
        var seeded = await Seeded();
        var one = Type("Meeting", "the seed", "Summarizing");
        var two = Type("meeting", "my text");

        var ids = await import.AddTypes(One, [one, two], Seed, default);

        Assert.Equal(seeded.Id, ids[one.Id]);
        Assert.NotEqual(seeded.Id, ids[two.Id]);
        Assert.Equal(2, (await TypesOfOne()).Length);
    }

    [Theory]
    [InlineData(true, new[] { "Meeting", "Meeting (imported)" })]
    [InlineData(false, new[] { "Meeting" })]
    public async Task A_recording_that_starts_to_use_the_seed_at_the_same_moment_is_waited_for(bool stored, string[] names)
    {
        var seeded = await Seeded();
        await using var upload = Context();
        await using var held = await upload.Database.BeginTransactionAsync();
        await new PostgresRecordingRepository(upload).Add(
            new Recording(Guid.NewGuid(), One, "a.m4a", "audio/mp4", 1, Uploaded.ToUniversalTime(), Uploaded.ToUniversalTime(), "a", [], [], "nl-NL",
                RecordingState.Uploaded, null, DetailsConfirmed: false, TypeId: seeded.Id), default);

        var adding = import.AddTypes(One, [Type("Meeting", "my text")], Seed, default);
        await Blocked(1);
        if (stored) await held.CommitAsync();
        else await held.RollbackAsync();
        await adding.WaitAsync(TimeSpan.FromSeconds(30));

        var types = await TypesOfOne();
        Assert.Equal(names, types.Select(t => t.Item2));
        Assert.Equal(stored ? "the seed" : "my text", types.Single(t => t.Item1 == seeded.Id).Item3);
    }

    [Fact]
    public async Task A_stop_while_the_replace_waits_leaves_the_seed()
    {
        var seeded = await Seeded();
        await using var other = Context();
        await using var held = await other.Database.BeginTransactionAsync();
        await other.Database.ExecuteSqlRawAsync("LOCK TABLE recordings IN ROW EXCLUSIVE MODE");
        using var stop = new CancellationTokenSource();

        var adding = import.AddTypes(One, [Type("Meeting", "my text")], Seed, stop.Token);
        await Blocked(1);
        await stop.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => adding.WaitAsync(TimeSpan.FromSeconds(30)));
        await held.RollbackAsync();
        Assert.Equal([(seeded.Id, "Meeting", "the seed", "Summarizing")], await TypesOfOne());
    }

    private async Task Blocked(int sessions)
    {
        await using var watch = Context();
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        while (await watch.Database
            .SqlQuery<int>($"SELECT count(*)::int AS \"Value\" FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")
            .SingleAsync(limit.Token) < sessions)
            await Task.Delay(20, limit.Token);
    }

    [Fact]
    public async Task Only_a_step_that_was_never_saved_is_taken_over()
    {
        var store = new PostgresStepSettingsStore(db);
        await store.Save(One, new StepSetting("correct", true, "opus"), default);

        var added = await import.AddStepSettings(One,
        [
            new StepSetting("correct", false, "haiku"),
            new StepSetting("speakers", false, "opus"),
            new StepSetting("output", false, "opus"),
            new StepSetting("unknown", true, "opus"),
        ], default);

        Assert.Equal(1, added);
        Assert.Equal(new StepSetting("correct", true, "opus"), await store.Get(One, "correct", default));
        Assert.Equal(new StepSetting("speakers", false, "opus"), await store.Get(One, "speakers", default));
        Assert.Equal(new StepSetting("output", true, "sonnet"), await store.Get(One, "output", default));
    }

    private async Task<Guid> Added(TenantId tenant)
    {
        var file = Exported();
        await import.Add(tenant, file.Id, file, NoTypes, default);
        return file.Id;
    }

    [Fact]
    public async Task Join_links_all_parts_once()
    {
        var (joined, a, b) = (await Added(One), await Added(One), await Added(One));

        await import.Join(One, joined, [b, a], default);
        await import.Join(One, joined, [b, a], default);

        Assert.Equal([b, a], await new PostgresRecordingJoins(db).PartsOf(One, joined, default));
    }

    [Fact]
    public async Task A_join_that_another_import_links_first_links_nothing_more()
    {
        var (joined, a) = (await Added(One), await Added(One));
        await using var other = Context();
        await using var held = await other.Database.BeginTransactionAsync();
        await other.Database.ExecuteSqlAsync($"INSERT INTO recording_joins (joined_id, part_id, position) VALUES ({joined}, {a}, 1)");

        var join = import.Join(One, joined, [a], default);
        await Blocked(1);
        await held.CommitAsync();
        await join.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal([a], await new PostgresRecordingJoins(db).PartsOf(One, joined, default));
    }

    [Fact]
    public async Task Join_with_a_missing_or_foreign_part_links_nothing()
    {
        var (joined, a, theirs) = (await Added(One), await Added(One), await Added(Two));

        await import.Join(One, joined, [a, Guid.NewGuid()], default);
        await import.Join(One, joined, [a, theirs], default);
        await import.Join(One, joined, [a, a], default);
        await import.Join(One, Guid.NewGuid(), [a], default);

        Assert.Equal(0, await db.RecordingJoins.CountAsync());
        Assert.NotNull(await Get(One, joined));
    }
}
