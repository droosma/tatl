using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.TestSupport;
using Microsoft.Extensions.Options;
using Npgsql;
using Tatl.TestSupport;
using Testcontainers.PostgreSql;

namespace Tatl.Adapters.Tests;

[Trait("Backend", "Postgres")]
public class PostgresTests : IClassFixture<PostgresTests.Server>, IAsyncLifetime
{
    // One container per class; each test gets its own database on it.
    public sealed class Server : IAsyncLifetime
    {
        private readonly PostgreSqlContainer container = new PostgreSqlBuilder("postgres:17-alpine").Build();

        public Task InitializeAsync() => container.StartAsync();

        public Task DisposeAsync() => container.DisposeAsync().AsTask();

        public async Task<string> CreateDatabase()
        {
            var name = "t" + Guid.NewGuid().ToString("N");
            await using var connection = new NpgsqlConnection(container.GetConnectionString());
            await connection.OpenAsync();
            await using var command = new NpgsqlCommand($"CREATE DATABASE {name}", connection);
            await command.ExecuteNonQueryAsync();
            return new NpgsqlConnectionStringBuilder(container.GetConnectionString()) { Database = name, Pooling = false }.ConnectionString;
        }
    }

    private readonly Server server;
    private string connectionString = "";

    public PostgresTests(Server server) => this.server = server;

    public async Task InitializeAsync() => connectionString = await server.CreateDatabase();

    public Task DisposeAsync() => Task.CompletedTask;

    private ServiceProvider Services()
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddDbContext<TatlDbContext>(options => TatlDbContext.Configure(options, connectionString));
        services.AddDataProtection().SetApplicationName("tatl").PersistKeysToDbContext<TatlDbContext>();
        services.AddScoped<ISpeechConnectionStore, SpeechConnectionStore>();
        services.AddScoped<IClaudeConnectionStore, ClaudeConnectionStore>();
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
    public async Task Worker_heartbeat_upserts_and_reports_the_newest()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var heartbeat = new PostgresWorkerHeartbeat(db);
        Assert.Null(await heartbeat.Latest(default));

        await heartbeat.Beat("worker", default);
        await heartbeat.Beat("worker", default);

        Assert.Equal(1, await db.WorkerHeartbeats.CountAsync());
        Assert.InRange((DateTimeOffset.UtcNow - (await heartbeat.Latest(default))!.Value).TotalSeconds, -5, 30);
    }

    private async Task<ServiceProvider> ConnectionTestServices()
    {
        var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        return services;
    }

    [Fact]
    public async Task Connection_tests_request_lease_finish()
    {
        using var services = await ConnectionTestServices();
        await ConnectionTestsContract.Request_lease_finish(new PostgresConnectionTests(services.GetRequiredService<TatlDbContext>()));
    }

    [Fact]
    public async Task Connection_tests_of_a_lost_worker_end_after_three_attempts()
    {
        using var services = await ConnectionTestServices();
        await ConnectionTestsContract.A_lost_worker_ends_after_three_attempts(new PostgresConnectionTests(services.GetRequiredService<TatlDbContext>()));
    }

    [Fact]
    public async Task Connection_tests_request_on_an_expired_lease_starts_again()
    {
        using var services = await ConnectionTestServices();
        await ConnectionTestsContract.A_request_on_an_expired_lease_starts_again(new PostgresConnectionTests(services.GetRequiredService<TatlDbContext>()));
    }

    [Fact]
    public async Task Save_and_delete_of_a_connection_remove_its_test_and_drop_a_late_result()
    {
        var one = TenantId.Parse("github:1");
        var two = TenantId.Parse("github:2");
        var endpoint = new Uri("https://mine.cognitiveservices.azure.com/");
        using var services = await ConnectionTestServices();
        var tests = new PostgresConnectionTests(services.GetRequiredService<TatlDbContext>());
        var speech = services.GetRequiredService<ISpeechConnectionStore>();
        var claude = services.GetRequiredService<IClaudeConnectionStore>();
        await speech.Save(one, endpoint, "0123456789abcdefABCD", default);
        await claude.Save(one, "claude-token-0001-abcdefgh", default);
        await tests.Request(one, ConnectionService.Speech, default);
        await tests.Request(one, ConnectionService.Claude, default);
        await tests.Request(two, ConnectionService.Speech, default);

        var lease = (await tests.Lease(TimeSpan.FromMinutes(2), default))!;
        Assert.Equal((one, ConnectionService.Speech), (lease.Tenant, lease.Service));
        await speech.Save(one, endpoint, "9999999999abcdefABCD", default);
        await tests.Finish(lease, null, default);
        Assert.Null(await tests.Get(one, ConnectionService.Speech, default));
        Assert.NotNull(await tests.Get(two, ConnectionService.Speech, default));
        Assert.NotNull(await tests.Get(one, ConnectionService.Claude, default));

        await claude.Save(one, null, default); // nothing changes, so the result stays
        Assert.NotNull(await tests.Get(one, ConnectionService.Claude, default));
        await claude.Save(one, "claude-token-0002-abcdefgh", default);
        Assert.Null(await tests.Get(one, ConnectionService.Claude, default));

        await tests.Request(one, ConnectionService.Speech, default);
        await tests.Request(one, ConnectionService.Claude, default);
        await speech.Delete(one, default);
        await claude.Delete(one, default);
        Assert.Null(await tests.Get(one, ConnectionService.Speech, default));
        Assert.Null(await tests.Get(one, ConnectionService.Claude, default));
    }

    [Fact]
    public async Task Speech_store_encrypts_the_key_and_isolates_tenants()
    {
        const string key = "0123456789abcdefABCD";
        var one = TenantId.Parse("github:1");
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
        Assert.Null(await store.Get(TenantId.Parse("github:2"), default));
        Assert.Null(await store.UnprotectKey(TenantId.Parse("github:2"), default));

        await store.Delete(one, default);
        Assert.Null(await store.Get(one, default));
    }

    [Fact]
    public async Task Claude_store_encrypts_per_tenant_and_model_only_save_keeps_token_and_saved_at()
    {
        const string token = "sk-ant-oat01-0123456789abcdefWXYZ";
        var a = TenantId.Parse("github:1");
        var b = TenantId.Parse("github:2");
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var store = services.GetRequiredService<IClaudeConnectionStore>();

        await Assert.ThrowsAsync<InvalidOperationException>(() => store.Save(a, null, default));
        await store.Save(a, token, default);
        Assert.Equal(token, await store.UnprotectToken(a, default));
        Assert.DoesNotContain(token, (await db.ClaudeConnections.AsNoTracking().SingleAsync()).ProtectedToken);
        var first = (await store.Get(a, default))!;
        Assert.Equal("WXYZ", first.TokenLast4);

        await store.Save(a, null, default);
        var second = (await store.Get(a, default))!;
        Assert.Equal(first.SavedAt, second.SavedAt);
        Assert.Equal(token, await store.UnprotectToken(a, default));

        // A token copied to another tenant's row does not decrypt there.
        await store.Save(b, token, default);
        var copied = (await db.ClaudeConnections.AsNoTracking().SingleAsync(r => r.UserId == "1")).ProtectedToken;
        await db.ClaudeConnections.Where(r => r.UserId == "2").ExecuteUpdateAsync(u => u.SetProperty(r => r.ProtectedToken, copied));
        Assert.Null(await store.UnprotectToken(b, default));

        await store.Delete(a, default);
        Assert.Null(await store.Get(a, default));
        Assert.Null(await store.UnprotectToken(a, default));
    }

    private sealed class CountingLogger<T> : Microsoft.Extensions.Logging.ILogger<T>
    {
        public int Warnings;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(Microsoft.Extensions.Logging.LogLevel logLevel) => true;
        public void Log<TState>(Microsoft.Extensions.Logging.LogLevel logLevel, Microsoft.Extensions.Logging.EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel == Microsoft.Extensions.Logging.LogLevel.Warning)
            {
                Warnings++;
            }
        }
    }

    [Fact]
    public async Task Speech_key_is_bound_to_its_tenant_and_v1_keys_do_not_decrypt()
    {
        const string key = "0123456789abcdefABCD";
        var a = TenantId.Parse("github:1");
        var b = TenantId.Parse("github:2");
        var endpoint = new Uri("https://mine.cognitiveservices.azure.com/");
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var provider = new EphemeralDataProtectionProvider();
        var logger = new CountingLogger<SpeechConnectionStore>();
        var store = new SpeechConnectionStore(db, provider, logger);

        await store.Save(a, endpoint, key, default);
        Assert.Equal(key, await store.UnprotectKey(a, default));

        // Copy A's ciphertext into B's row.
        await store.Save(b, endpoint, key, default);
        var copied = (await db.SpeechConnections.AsNoTracking().SingleAsync(r => r.UserId == "1")).ProtectedKey;
        await db.SpeechConnections.Where(r => r.UserId == "2").ExecuteUpdateAsync(u => u.SetProperty(r => r.ProtectedKey, copied));
        Assert.Null(await store.UnprotectKey(b, default));
        Assert.Equal(1, logger.Warnings);

        // A v1 row (old shared purpose) no longer decrypts.
        var v1 = provider.CreateProtector("Tatl.SpeechKey.v1").Protect(key);
        await db.SpeechConnections.Where(r => r.UserId == "1").ExecuteUpdateAsync(u => u.SetProperty(r => r.ProtectedKey, v1));
        Assert.Null(await store.UnprotectKey(a, default));

        await store.Delete(a, default);
        Assert.Null(await store.UnprotectKey(a, default));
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

        Assert.True(await repository.UpdateMetadata(a, recording.Id, new RecordingPatch(null, false, null, null, ["x", "y"], null), default));
        var updated = (await repository.Get(a, recording.Id, default))!;
        Assert.Equal(["x", "y"], updated.Tags);
        Assert.Equal("a", updated.Title);
        Assert.False(await repository.UpdateMetadata(b, recording.Id, new RecordingPatch(null, false, "hijack", null, null, null), default));
        Assert.Equal("a", (await repository.Get(a, recording.Id, default))!.Title);
    }

    [Fact]
    public async Task Rename_and_delete_label_change_every_recording_of_the_tenant_only()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repository = new PostgresRecordingRepository(db);
        var a = new TenantId("github", "1");
        var b = new TenantId("github", "2");
        Recording Make(TenantId t, string[] attendees, string[] tags) => new(Guid.NewGuid(), t, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", attendees, tags, "", RecordingState.Done, null);
        var one = Make(a, ["piet", "Ann"], ["x"]);
        var two = Make(a, ["PIET"], ["x", "y"]);
        var merged = Make(a, ["piet", "Piet"], []);
        var none = Make(a, ["Ann"], []);
        var other = Make(b, ["piet"], ["x"]);
        foreach (var r in new[] { one, two, merged, none, other }) await repository.Add(r, default);

        Assert.Equal(3, await repository.RenameLabel(a, LabelKind.Attendee, "piet", "Piet", default));
        Assert.Equal(["Piet", "Ann"], (await repository.Get(a, one.Id, default))!.Attendees);
        Assert.Equal(["Piet"], (await repository.Get(a, two.Id, default))!.Attendees);
        Assert.Equal(["Piet"], (await repository.Get(a, merged.Id, default))!.Attendees);
        Assert.Equal(["piet"], (await repository.Get(b, other.Id, default))!.Attendees);

        Assert.Equal(0, await repository.RenameLabel(a, LabelKind.Tag, "X", "z", default)); // tags match exactly
        Assert.Equal(2, await repository.RenameLabel(a, LabelKind.Tag, "x", "z", default));
        Assert.Equal(["z", "y"], (await repository.Get(a, two.Id, default))!.Tags);

        Assert.Equal(3, await repository.DeleteLabel(a, LabelKind.Attendee, "piet", default));
        Assert.Equal(["Ann"], (await repository.Get(a, one.Id, default))!.Attendees);
        Assert.Empty((await repository.Get(a, two.Id, default))!.Attendees);
        Assert.Equal(["x"], (await repository.Get(b, other.Id, default))!.Tags);
    }

    [Fact]
    public async Task Queue_gauges_show_pending_jobs_oldest_age_and_stuck_recordings()
    {
        using var services = Services();
        await Migrate();
        var tenant = new TenantId("github", "1");
        await AddRecording(RecordingState.Transcribing); // running, no job: stuck
        await new PostgresJobQueue(NewDb()).Enqueue(tenant, Guid.NewGuid(), default);
        await new PostgresJobQueue(NewDb()).Enqueue(tenant, Guid.NewGuid(), default);
        await Task.Delay(50);
        var root = Directory.CreateTempSubdirectory("tatl-gauges-").FullName;
        await File.WriteAllBytesAsync(Path.Combine(root, "a.bin"), new byte[1234]);
        try
        {
            using var capture = new MeterCapture();
            var gauges = new PipelineGauges(services.GetRequiredService<IServiceScopeFactory>(), Options.Create(new TatlStorageOptions { DataRoot = root }));
            await gauges.Sample(default);
            capture.Observe();

            // The meter is static: take the newest gauge of each name.
            double Last(string name) => capture.Of(name).Last().Value;
            Assert.Equal(2, Last("tatl.queue.pending"));
            Assert.True(Last("tatl.queue.oldest_pending_age") > 0);
            Assert.Equal(1, Last("tatl.recordings.stuck"));
            Assert.Equal(1234, Last("tatl.artifacts.bytes"));
        }
        finally { Directory.Delete(root, true); }
    }

    [Fact]
    public async Task Expired_lease_and_finish_are_measured()
    {
        using var services = Services();
        await Migrate();
        var tenant = new TenantId("github", "1");
        await new PostgresJobQueue(NewDb()).Enqueue(tenant, Guid.NewGuid(), default);
        using var capture = new MeterCapture();
        await new PostgresJobQueue(NewDb()).Lease(TimeSpan.FromMilliseconds(50), default);
        await Task.Delay(200);
        var again = (await new PostgresJobQueue(NewDb()).Lease(TimeSpan.FromMinutes(1), default))!;
        await new PostgresJobQueue(NewDb()).Complete(again, default);

        Assert.Equal(1, Assert.Single(capture.Of("tatl.job.lease_expired")).Value);
        var attempts = Assert.Single(capture.Of("tatl.job.attempts"));
        Assert.Equal((2, "Done"), ((int)attempts.Value, attempts.Tags["status"]));
        capture.AssertNoForbiddenLabels();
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

        var first = (await queue.Lease(TimeSpan.FromSeconds(1), default))!;
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
        await Task.Delay(1500);
        var second = (await queue.Lease(TimeSpan.FromMinutes(1), default))!;

        Assert.Equal(first.JobId, second.JobId);
        Assert.Equal(recordingId, second.RecordingId);
        await queue.Complete(first, default); // stale token: no effect
        Assert.Equal("Leased", (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Status);
        await queue.Complete(second, default);
        Assert.Equal("Done", (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Status);
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
    }

    private static readonly TenantId One = new("github", "1");

    private async Task<Recording> AddRecording(RecordingState state)
    {
        var r = new Recording(Guid.NewGuid(), One, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", state, null);
        await new PostgresRecordingRepository(NewDb()).Add(r, default);
        return r;
    }

    private async Task Migrate()
    {
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
    }

    [Fact]
    public async Task Enqueue_twice_leaves_one_live_job()
    {
        await Migrate();
        var queue = new PostgresJobQueue(NewDb());
        var id = Guid.NewGuid();
        Assert.True(await queue.Enqueue(One, id, default));
        Assert.False(await queue.Enqueue(One, id, default));
        Assert.Equal(1, await NewDb().PipelineJobs.CountAsync(j => j.RecordingId == id));
    }

    [Fact]
    public async Task Side_requests_queue_lease_expire_and_finish()
    {
        await Migrate();
        var a = await AddRecording(RecordingState.Done);
        var b = await AddRecording(RecordingState.Done);
        SideRequestQueue Q() => new(NewDb());
        Assert.True(await Q().Enqueue(One, a.Id, "html", "k", default));
        Assert.False(await Q().Enqueue(One, a.Id, "html", "k", default));
        Assert.True(await Q().Enqueue(One, b.Id, "html", "k", default));

        var first = (await Q().Lease(TimeSpan.FromSeconds(2), default))!;
        Assert.Equal((a.Id, "html", "k"), (first.RecordingId, first.Kind, first.Key));
        Assert.Equal(b.Id, (await Q().Lease(TimeSpan.FromMinutes(1), default))!.RecordingId);

        await Task.Delay(2200);
        var again = (await Q().Lease(TimeSpan.FromMinutes(1), default))!; // the expired lease
        Assert.Equal(first.Id, again.Id);
        await Q().Fail(again, "unknown-kind", default);
        Assert.Equal(new SideRequestState(SideRequestStatus.Failed, "unknown-kind"), await Q().Latest(One, a.Id, "html", "k", default));

        Assert.True(await Q().Enqueue(One, a.Id, "html", "k", default)); // the failed one is not live
        Assert.Equal(SideRequestStatus.Pending, (await Q().Latest(One, a.Id, "html", "k", default))!.Status);
        var next = (await Q().Lease(TimeSpan.FromMinutes(1), default))!;
        await Q().Complete(next, default);
        Assert.Equal(new SideRequestState(SideRequestStatus.Done, null), await Q().Latest(One, a.Id, "html", "k", default));
        Assert.Null(await Q().Latest(One, a.Id, "html", "other", default));

        Assert.True(await new PostgresRecordingRepository(NewDb()).Delete(One, a.Id, default));
        Assert.Equal([b.Id], await NewDb().SideRequests.Select(r => r.RecordingId).Distinct().ToListAsync());
    }

    [Fact]
    public async Task Delete_removes_the_recording_its_job_and_steps_and_nothing_else()
    {
        await Migrate();
        var gone = await AddRecording(RecordingState.Queued);
        var kept = await AddRecording(RecordingState.Queued);
        foreach (var r in new[] { gone, kept })
        {
            await new PostgresJobQueue(NewDb()).Enqueue(One, r.Id, default);
            await new PostgresStepStore(NewDb()).Put(One, new StepRecord(r.Id, "convert", "f", "audio.wav", DateTimeOffset.UtcNow), default);
        }

        Assert.False(await new PostgresRecordingRepository(NewDb()).Delete(new TenantId("github", "2"), gone.Id, default));
        Assert.True(await new PostgresRecordingRepository(NewDb()).Delete(One, gone.Id, default));
        Assert.False(await new PostgresRecordingRepository(NewDb()).Delete(One, gone.Id, default));

        var db = NewDb();
        Assert.Equal([kept.Id], await db.Recordings.Select(r => r.Id).ToListAsync());
        Assert.Equal([kept.Id], await db.PipelineJobs.Select(j => j.RecordingId).ToListAsync());
        Assert.Equal([kept.Id], await db.StepRecords.Select(j => j.RecordingId).ToListAsync());

        // A step that ends after the delete writes no row.
        await new PostgresStepStore(NewDb()).Put(One, new StepRecord(gone.Id, "correct", "f", "c.txt", DateTimeOffset.UtcNow), default);
        Assert.Equal(1, await NewDb().StepRecords.CountAsync());
    }

    [Fact]
    public async Task Concurrent_retries_give_one_success_and_one_live_job()
    {
        await Migrate();
        var r = await AddRecording(RecordingState.Failed);
        var results = await Task.WhenAll(Enumerable.Range(0, 2).Select(_ => Task.Run(
            () => new PostgresRecordingRepository(NewDb()).TryMarkQueuedForRetry(One, r.Id, default))));
        Assert.Equal(1, results.Count(x => x));
        Assert.Equal(1, await NewDb().PipelineJobs.CountAsync(j => j.RecordingId == r.Id && (j.Status == "Pending" || j.Status == "Leased")));
        Assert.Equal("Queued", (await NewDb().Recordings.AsNoTracking().SingleAsync(x => x.Id == r.Id)).State);
    }

    [Fact]
    public async Task Retry_from_Transcribing_or_Done_needs_no_live_job()
    {
        await Migrate();
        var stuck = await AddRecording(RecordingState.Transcribing);
        var repo = new PostgresRecordingRepository(NewDb());
        Assert.True(await repo.TryMarkQueuedForRetry(One, stuck.Id, default));   // no job: stuck
        Assert.False(await repo.TryMarkQueuedForRetry(One, stuck.Id, default));  // live Pending job

        var queue = new PostgresJobQueue(NewDb());
        var lease = (await queue.Lease(TimeSpan.FromMilliseconds(50), default))!;
        await Task.Delay(200); // lease expired: the worker is gone
        Assert.True(await repo.TryMarkQueuedForRetry(One, stuck.Id, default));
        var job = await NewDb().PipelineJobs.AsNoTracking().SingleAsync(j => j.RecordingId == stuck.Id);
        Assert.Equal(("Pending", lease.JobId), (job.Status, job.Id));
        Assert.True(await repo.TryMarkQueuedForRetry(One, (await AddRecording(RecordingState.Done)).Id, default)); // the host allows Done only for an outdated transcript
    }

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public DateTimeOffset Now = now;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public async Task SetState_records_how_long_the_recording_stayed_in_the_state_it_leaves()
    {
        await Migrate();
        var r = await AddRecording(RecordingState.Queued);
        var clock = new FixedClock(new DateTimeOffset(2026, 12, 7, 10, 0, 0, TimeSpan.Zero));
        await new PostgresRecordingRepository(NewDb(), clock).SetState(r.Id, RecordingState.AwaitingAnswers, null, null, null, default);
        using var metrics = new MetricCapture();
        clock.Now = clock.Now.AddSeconds(90);
        Assert.True(await new PostgresRecordingRepository(NewDb(), clock).SetState(r.Id, RecordingState.Queued, null, null, RecordingState.AwaitingAnswers, default));
        Assert.False(await new PostgresRecordingRepository(NewDb(), clock).SetState(r.Id, RecordingState.Done, null, null, RecordingState.AwaitingAnswers, default));
        var sample = Assert.Single(metrics.Of("tatl.state.duration"));
        Assert.Equal(90, sample.Value);
        Assert.Equal("AwaitingAnswers", sample.Tags["state"]);
    }

    [Fact]
    public async Task Retry_from_AwaitingAnswers_needs_no_live_job()
    {
        await Migrate();
        var r = await AddRecording(RecordingState.AwaitingAnswers);
        var repo = new PostgresRecordingRepository(NewDb());
        Assert.True(await repo.TryMarkQueuedForRetry(One, r.Id, default));
        Assert.Equal(1, await NewDb().PipelineJobs.CountAsync(j => j.RecordingId == r.Id && j.Status == "Pending"));
        Assert.False(await repo.TryMarkQueuedForRetry(One, r.Id, default));
        Assert.True(await repo.TryMarkQueuedForRetry(One, (await AddRecording(RecordingState.Correcting)).Id, default));
    }

    [Fact]
    public async Task Renewed_lease_is_not_leased_by_a_second_worker()
    {
        await Migrate();
        var queue = new PostgresJobQueue(NewDb());
        await queue.Enqueue(One, Guid.NewGuid(), default);
        var lease = (await queue.Lease(TimeSpan.FromMilliseconds(300), default))!;
        await Task.Delay(150);
        await queue.Renew(lease, TimeSpan.FromMinutes(1), default);
        await Task.Delay(300); // past the first expiry
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
    }

    [Fact]
    public async Task Released_job_is_leased_at_once_without_using_an_attempt()
    {
        await Migrate();
        var queue = new PostgresJobQueue(NewDb());
        await queue.Enqueue(One, Guid.NewGuid(), default);
        var lease = (await queue.Lease(TimeSpan.FromMinutes(1), default))!;
        await queue.Release(lease, default);
        Assert.NotNull(await queue.Lease(TimeSpan.FromMinutes(1), default));
        Assert.Equal(1, (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Attempts);
    }

    [Fact]
    public async Task Deferred_job_is_not_leased_before_its_time_and_the_attempt_does_not_count()
    {
        await Migrate();
        var queue = new PostgresJobQueue(NewDb());
        await queue.Enqueue(One, Guid.NewGuid(), default);
        var lease = (await queue.Lease(TimeSpan.FromMinutes(1), default))!;
        await queue.Defer(lease with { Token = Guid.NewGuid() }, DateTimeOffset.UtcNow.AddHours(1), default); // stale token: no change
        Assert.Equal("Leased", (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Status);
        await queue.Defer(lease, DateTimeOffset.UtcNow.AddHours(1), default);
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
        Assert.Equal(0, (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Attempts);
        await queue.Defer(lease, DateTimeOffset.UtcNow.AddSeconds(-1), default); // lease token is cleared: no change
        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
        await NewDb().Database.ExecuteSqlRawAsync("UPDATE pipeline_jobs SET not_before = now() - interval '1 second'");
        Assert.Equal(lease.JobId, (await queue.Lease(TimeSpan.FromMinutes(1), default))!.JobId);
    }

    [Fact]
    public async Task Retry_from_BlockedAuth_queues_a_new_job_after_the_failed_one()
    {
        await Migrate();
        var r = await AddRecording(RecordingState.BlockedAuth);
        var queue = new PostgresJobQueue(NewDb());
        await queue.Enqueue(One, r.Id, default);
        await queue.Fail((await queue.Lease(TimeSpan.FromMinutes(1), default))!, "auth", default);
        Assert.True(await new PostgresRecordingRepository(NewDb()).TryMarkQueuedForRetry(One, r.Id, default));
        Assert.Equal(1, await NewDb().PipelineJobs.CountAsync(j => j.RecordingId == r.Id && j.Status == "Pending"));
        Assert.Equal("Queued", (await NewDb().Recordings.AsNoTracking().SingleAsync(x => x.Id == r.Id)).State);
    }

    [Fact]
    public async Task Retry_from_BlockedQuota_reuses_the_deferred_job()
    {
        await Migrate();
        var r = await AddRecording(RecordingState.BlockedQuota);
        var queue = new PostgresJobQueue(NewDb());
        await queue.Enqueue(One, r.Id, default);
        var lease = (await queue.Lease(TimeSpan.FromMinutes(1), default))!;
        await queue.Defer(lease, DateTimeOffset.UtcNow.AddHours(1), default);
        Assert.True(await new PostgresRecordingRepository(NewDb()).TryMarkQueuedForRetry(One, r.Id, default));
        var job = await NewDb().PipelineJobs.AsNoTracking().SingleAsync(j => j.RecordingId == r.Id);
        Assert.Equal((lease.JobId, null), (job.Id, job.NotBefore));
        Assert.Equal("Queued", (await NewDb().Recordings.AsNoTracking().SingleAsync(x => x.Id == r.Id)).State);
    }

    [Fact]
    public async Task RequeueForCorrection_queues_only_blocked_and_uncorrected_recordings_of_the_tenant()
    {
        await Migrate();
        var blocked = await AddRecording(RecordingState.BlockedAuth);
        var uncorrected = await AddRecording(RecordingState.Done);
        var corrected = await AddRecording(RecordingState.Done);
        await new PostgresStepStore(NewDb()).Put(One, new StepRecord(corrected.Id, PipelineSteps.Correct, "f", "a", DateTimeOffset.UtcNow), default);
        var other = new Recording(Guid.NewGuid(), new TenantId("github", "2"), "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.BlockedAuth, null);
        await new PostgresRecordingRepository(NewDb()).Add(other, default);

        var repo = new PostgresRecordingRepository(NewDb());
        Assert.Equal(2, await repo.RequeueForCorrection(One, default));
        Assert.Equal(0, await repo.RequeueForCorrection(One, default));
        var states = await NewDb().Recordings.AsNoTracking().ToDictionaryAsync(x => x.Id, x => x.State);
        Assert.Equal(("Queued", "Queued", "Done", "BlockedAuth"), (states[blocked.Id], states[uncorrected.Id], states[corrected.Id], states[other.Id]));
        var jobs = await NewDb().PipelineJobs.AsNoTracking().Select(j => j.RecordingId).ToListAsync();
        Assert.Equal(new[] { blocked.Id, uncorrected.Id }.Order(), jobs.Order());
    }

    [Fact]
    public async Task RequeueForCorrection_leaves_done_recordings_alone_while_Correct_is_off()
    {
        await Migrate();
        var blocked = await AddRecording(RecordingState.BlockedAuth);
        var done = await AddRecording(RecordingState.Done);
        await new PostgresStepSettingsStore(NewDb()).Save(One, new StepSetting(PipelineSteps.Correct, false, "haiku"), default);

        Assert.Equal(1, await new PostgresRecordingRepository(NewDb()).RequeueForCorrection(One, default));
        var states = await NewDb().Recordings.AsNoTracking().ToDictionaryAsync(x => x.Id, x => x.State);
        Assert.Equal(("Queued", "Done"), (states[blocked.Id], states[done.Id]));
    }

    [Fact]
    public async Task The_step_settings_migration_copies_the_claude_model_into_a_correct_row()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261204202740_RecordingType");
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO claude_connections (provider, user_id, protected_token, token_last4, model, saved_at)
            VALUES ('github', '1', 'p', 'abcd', 'sonnet', now())
            """);
        await migrator.MigrateAsync();
        var store = new PostgresStepSettingsStore(NewDb());
        Assert.Equal(new StepSetting("correct", true, "sonnet"), await store.Get(One, "correct", default));
    }

    [Fact]
    public async Task Step_settings_list_defaults_save_per_tenant_and_reject_bad_input()
    {
        await Migrate();
        var store = new PostgresStepSettingsStore(NewDb());
        var other = TenantId.Parse("github:2");
        Assert.Equal(PipelineStepCatalog.Defaults, await store.List(One, default));

        await store.Save(One, new StepSetting("correct", false, "sonnet"), default);
        await store.Save(One, new StepSetting("correct", false, "sonnet"), default); // upsert
        Assert.Equal(new StepSetting("correct", false, "sonnet"), await new PostgresStepSettingsStore(NewDb()).Get(One, "correct", default));
        Assert.Equal(PipelineStepCatalog.Defaults, await store.List(other, default));

        await Assert.ThrowsAsync<ArgumentException>(() => store.Save(One, new StepSetting("correct", true, "--x"), default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.Save(One, new StepSetting("output", false, "sonnet"), default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.Save(One, new StepSetting("nope", true, "haiku"), default));
    }

    [Fact]
    public async Task The_migration_confirms_the_details_of_existing_recordings()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261203210331_ClaudeConnections");
        var id = Guid.NewGuid();
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO recordings (id, provider, user_id, file_name, content_type, size_bytes, uploaded_at, title, attendees, tags, locales, state)
            VALUES ({id}, 'github', '1', 'a.m4a', 'audio/mp4', 1, now(), 't', ARRAY[]::text[], ARRAY[]::text[], '', 'Done')
            """);
        await migrator.MigrateAsync();
        Assert.True((await NewDb().Recordings.AsNoTracking().SingleAsync(x => x.Id == id)).DetailsConfirmed);
    }

    [Fact]
    public async Task ConfirmStale_queues_only_AwaitingDetails_recordings_older_than_the_cutoff()
    {
        await Migrate();
        var old = await AddAwaiting(DateTimeOffset.UtcNow.AddMinutes(-11));
        var fresh = await AddAwaiting(DateTimeOffset.UtcNow.AddMinutes(-5));
        var transcribing = await AddRecording(RecordingState.Transcribing);
        Assert.Equal(1, await new PostgresRecordingRepository(NewDb()).ConfirmStale(DateTimeOffset.UtcNow.AddMinutes(-10), default));
        var rows = await NewDb().Recordings.AsNoTracking().ToDictionaryAsync(x => x.Id);
        Assert.Equal(("Queued", true), (rows[old.Id].State, rows[old.Id].DetailsConfirmed));
        Assert.Equal(("AwaitingDetails", false), (rows[fresh.Id].State, rows[fresh.Id].DetailsConfirmed));
        Assert.Equal("Transcribing", rows[transcribing.Id].State);
        Assert.Equal(1, await NewDb().PipelineJobs.CountAsync());
    }

    [Fact]
    public async Task A_recording_with_an_unfinished_part_is_not_queued_until_the_part_is_stored()
    {
        await Migrate();
        var r = await AddAwaiting(DateTimeOffset.UtcNow.AddMinutes(-11));
        var repo = new PostgresRecordingRepository(NewDb());
        Assert.Equal(PartOutcome.Ok, await repo.AddPart(One, r.Id, 2, "b.m4a", "audio/mp4", 5, default));
        Assert.Equal(PartOutcome.Duplicate, await repo.AddPart(One, r.Id, 2, "b.m4a", "audio/mp4", 5, default));
        Assert.Equal(PartOutcome.NotFound, await repo.AddPart(new TenantId("github", "2"), r.Id, 3, "c.m4a", "audio/mp4", 5, default));

        Assert.Equal(0, await repo.ConfirmStale(DateTimeOffset.UtcNow.AddMinutes(-10), default)); // the sweeper waits
        Assert.False(await repo.TryMarkQueuedForRetry(One, r.Id, default));
        await repo.QueueUploaded(r, default);
        Assert.Equal("AwaitingDetails", (await NewDb().Recordings.AsNoTracking().SingleAsync()).State);
        Assert.Equal(0, await NewDb().PipelineJobs.CountAsync());

        await repo.CompletePart(One, r.Id, 2, default);
        Assert.True(await repo.TryMarkQueuedForRetry(One, r.Id, default));
        Assert.Equal(1, await NewDb().PipelineJobs.CountAsync());
        Assert.Equal([1, 2], (await repo.Parts(One, r.Id, default)).Select(p => p.Number));
    }

    [Fact]
    public async Task Part_order_needs_every_part_once_and_delete_removes_the_parts()
    {
        await Migrate();
        var r = await AddAwaiting(DateTimeOffset.UtcNow);
        var repo = new PostgresRecordingRepository(NewDb());
        await repo.AddPart(One, r.Id, 2, "b.m4a", "audio/mp4", 5, default);
        Assert.Equal(PartOutcome.Mismatch, await repo.SetPartOrder(One, r.Id, [2], default));
        Assert.Equal(PartOutcome.Ok, await repo.SetPartOrder(One, r.Id, [2, 1], default));
        Assert.Equal([2, 1], (await repo.Parts(One, r.Id, default)).Select(p => p.Number));
        Assert.True(await repo.Delete(One, r.Id, default));
        Assert.Equal(0, await NewDb().RecordingParts.CountAsync());
    }

    [Fact]
    public async Task Part_order_drops_an_unfinished_part_that_it_leaves_out_so_the_recording_can_queue()
    {
        await Migrate();
        var r = await AddAwaiting(DateTimeOffset.UtcNow);
        var repo = new PostgresRecordingRepository(NewDb());
        Assert.Equal(PartOutcome.Ok, await repo.SetPartOrder(One, r.Id, [1], default)); // every other file was removed before it began
        await repo.AddPart(One, r.Id, 2, "b.m4a", "audio/mp4", 5, default);
        await repo.AddPart(One, r.Id, 3, "c.m4a", "audio/mp4", 5, default);
        await repo.CompletePart(One, r.Id, 3, default);
        Assert.Equal(PartOutcome.Mismatch, await repo.SetPartOrder(One, r.Id, [1], default)); // a stored part stays
        Assert.Equal(PartOutcome.Ok, await repo.SetPartOrder(One, r.Id, [3, 1], default));
        Assert.Equal([3, 1], (await repo.Parts(One, r.Id, default)).Select(p => p.Number));
        Assert.True(await repo.TryMarkQueuedForRetry(One, r.Id, default));
    }

    private async Task<Recording> AddAwaiting(DateTimeOffset uploadedAt)
    {
        var r = new Recording(Guid.NewGuid(), One, "a.m4a", "audio/mp4", 1, uploadedAt, null, "t", [], [], "", RecordingState.AwaitingDetails, null, DetailsConfirmed: false);
        await new PostgresRecordingRepository(NewDb()).Add(r, default);
        return r;
    }

    [Fact]
    public async Task After_three_attempts_the_job_and_the_recording_fail_for_good()
    {
        await Migrate();
        var r = await AddRecording(RecordingState.Transcribing);
        var queue = new PostgresJobQueue(NewDb());
        await queue.Enqueue(One, r.Id, default);
        for (var i = 0; i < 3; i++)
        {
            Assert.NotNull(await queue.Lease(TimeSpan.FromMilliseconds(30), default));
            await Task.Delay(100);
        }

        Assert.Null(await queue.Lease(TimeSpan.FromMinutes(1), default));
        Assert.Equal("Failed", (await NewDb().PipelineJobs.AsNoTracking().SingleAsync()).Status);
        var row = await NewDb().Recordings.AsNoTracking().SingleAsync(x => x.Id == r.Id);
        Assert.Equal(("Failed", "internal"), (row.State, row.FailureReason));
    }

    [Fact]
    public async Task Step_store_upserts()
    {
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        var store = new PostgresStepStore(NewDb());
        var id = (await AddRecording(RecordingState.Queued)).Id;
        Assert.Null(await store.Get(One, id, "convert", default));
        await store.Put(One, new StepRecord(id, "convert", "f1", "a.wav", DateTimeOffset.UtcNow), default);
        await store.Put(One, new StepRecord(id, "convert", "f2", "b.wav", DateTimeOffset.UtcNow), default);
        var got = (await store.Get(One, id, "convert", default))!;
        Assert.Equal(("f2", "b.wav"), (got.Fingerprint, got.ArtifactName));
    }

    [Fact]
    public async Task Tenant_columns_migration_keeps_speech_connections_and_step_records()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await ((IInfrastructure<IServiceProvider>)db).Instance.GetRequiredService<IMigrator>().MigrateAsync("20261203084446_FailureDetail");
        var recording = Guid.NewGuid();
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO speech_connections (tenant, endpoint, protected_key, key_last4, updated_at) VALUES ('github:1', 'https://x.cognitiveservices.azure.com/', 'p', 'ABCD', now())
            """);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO recordings (id, provider, user_id, file_name, content_type, size_bytes, uploaded_at, title, attendees, tags, state, locales)
            VALUES ({recording}, 'github', '1', 'a.m4a', 'audio/mp4', 1, now(), 't', ARRAY[]::text[], ARRAY[]::text[], 'Done', 'nl-NL')
            """);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO step_records (recording_id, step, fingerprint, artifact_name, completed_at) VALUES ({recording}, 'convert', 'f', 'audio.wav', now())
            """);

        await db.Database.MigrateAsync();

        Assert.Equal("ABCD", (await services.GetRequiredService<ISpeechConnectionStore>().Get(TenantId.Parse("github:1"), default))!.KeyLast4);
        Assert.Equal("f", (await new PostgresStepStore(NewDb()).Get(One, recording, "convert", default))!.Fingerprint);
    }

    [Fact]
    public async Task Rename_migration_rewrites_summarizing_rows_and_back()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        var migrator = ((IInfrastructure<IServiceProvider>)db).Instance.GetRequiredService<IMigrator>();
        await migrator.MigrateAsync("20261204202740_RecordingType");
        var recording = Guid.NewGuid();
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO recordings (id, provider, user_id, file_name, content_type, size_bytes, uploaded_at, title, attendees, tags, state, locales)
            VALUES ({recording}, 'github', '1', 'a.m4a', 'audio/mp4', 1, now(), 't', ARRAY[]::text[], ARRAY[]::text[], 'Summarizing', 'nl-NL')
            """);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO step_records (provider, user_id, recording_id, step, fingerprint, artifact_name, completed_at) VALUES ('github', '1', {recording}, 'summarize', 'f', 'summary.draft.md', now())
            """);

        await migrator.MigrateAsync();

        var up = await new PostgresRecordingRepository(NewDb()).Get(One, recording, default);
        Assert.Equal(RecordingState.Writing, up!.State);
        Assert.Equal("output.draft.md", (await new PostgresStepStore(NewDb()).Get(One, recording, PipelineSteps.Output, default))!.ArtifactName);

        await migrator.MigrateAsync("20261204202740_RecordingType");
        Assert.Equal("Summarizing", await NewDb().Database.SqlQuery<string>($"SELECT state AS \"Value\" FROM recordings WHERE id = {recording}").SingleAsync());
        Assert.Equal("summarize", await NewDb().Database.SqlQuery<string>($"SELECT step AS \"Value\" FROM step_records WHERE recording_id = {recording}").SingleAsync());
    }

    private TatlDbContext NewDb()
    {
        var options = new DbContextOptionsBuilder<TatlDbContext>();
        TatlDbContext.Configure(options, connectionString);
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
        await repository.UpdateMetadata(tenant, recording.Id, new RecordingPatch(at.AddHours(1), false, null, null, null, null), default);

        Assert.Equal(at.AddHours(1), (await repository.Get(tenant, recording.Id, default))!.RecordedAt);
    }

    private async Task<(PostgresRecordingRepository Repo, TenantId Tenant, Recording Recording)> Seeded(RecordingState state = RecordingState.Uploaded)
    {
        var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repository = new PostgresRecordingRepository(db);
        var tenant = new TenantId("github", "1");
        var recording = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 10, DateTimeOffset.UtcNow, null, "old", [], [], "nl-NL", state, null);
        await repository.Add(recording, default);
        return (repository, tenant, recording);
    }

    // A second context: the form and the worker are different processes.
    private Task<PostgresRecordingRepository> OtherContext() => Task.FromResult(new PostgresRecordingRepository(NewDb()));

    [Fact]
    public async Task A_state_change_and_a_title_edit_at_the_same_time_both_survive()
    {
        var (worker, tenant, recording) = await Seeded();
        var form = await OtherContext();
        var stale = (await worker.Get(tenant, recording.Id, default))!; // the worker holds this snapshot
        await form.UpdateMetadata(tenant, recording.Id, new RecordingPatch(null, false, "new title", null, null, "en-US"), default);
        Assert.True(await worker.SetState(stale.Id, RecordingState.Converting, null, null, null, default));

        var result = (await form.Get(tenant, recording.Id, default))!;
        Assert.Equal(RecordingState.Converting, result.State);
        Assert.Equal("new title", result.Title);
        Assert.Equal("en-US", result.Locales);
    }

    [Fact]
    public async Task A_metadata_edit_after_Done_leaves_the_state_alone()
    {
        var (repo, tenant, recording) = await Seeded();
        await repo.SetState(recording.Id, RecordingState.Done, null, null, null, default);
        await (await OtherContext()).UpdateMetadata(tenant, recording.Id, new RecordingPatch(null, false, "x", null, null, null), default);
        Assert.Equal(RecordingState.Done, (await repo.Get(tenant, recording.Id, default))!.State);
    }

    [Fact]
    public async Task SetState_with_a_wrong_expected_state_changes_nothing()
    {
        var (repo, tenant, recording) = await Seeded();
        Assert.False(await repo.SetState(recording.Id, RecordingState.Done, null, null, RecordingState.Transcribing, default));
        Assert.Equal(RecordingState.Uploaded, (await repo.Get(tenant, recording.Id, default))!.State);
        Assert.True(await repo.SetState(recording.Id, RecordingState.Failed, "boom", 0.72, RecordingState.Uploaded, default));
        Assert.Equal("boom", (await repo.Get(tenant, recording.Id, default))!.FailureReason);
        Assert.Equal(0.72, (await repo.Get(tenant, recording.Id, default))!.FailureDetail);
    }

    [Fact]
    public async Task Output_type_names_are_unique_per_tenant_case_insensitive()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repository = new PostgresOutputTypeRepository(db);
        var one = TenantId.Parse("github:1");
        var two = TenantId.Parse("github:2");
        await repository.Add(one, "Meeting", "a", default);
        await Assert.ThrowsAsync<DuplicateNameException>(() => repository.Add(one, "MEETING", "b", default));
        var other = await repository.Add(one, "Call", "c", default);
        await Assert.ThrowsAsync<DuplicateNameException>(() => repository.Update(one, other.Id, "meeting", "c", default));
        await repository.Add(two, "Meeting", "a", default);
        Assert.Null(await repository.Update(two, other.Id, "Elsewhere", "x", default));
        Assert.Equal(DeleteOutcome.NotFound, (await repository.Delete(two, other.Id, default)).Outcome);
        Assert.Equal(DeleteOutcome.Deleted, (await repository.Delete(one, other.Id, default)).Outcome);
    }

    [Fact]
    public async Task Migration_sets_Summarizing_on_existing_Meeting_types_only()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261205130000_RenameSummarizeToOutput");
        var one = TenantId.Parse("github:1");
        await db.Database.ExecuteSqlAsync($"INSERT INTO output_types (provider, user_id, id, name, instructions, updated_at) VALUES ('github', '1', {Guid.NewGuid()}, 'Meeting', 'x', now()), ('github', '1', {Guid.NewGuid()}, 'Call', 'x', now())");
        await db.Database.MigrateAsync();
        var lines = (await new PostgresOutputTypeRepository(db).List(one, default)).ToDictionary(t => t.Name, t => t.StatusLine);
        Assert.Equal("Summarizing", lines["Meeting"]);
        Assert.Null(lines["Call"]);
    }

    [Fact]
    public async Task Concurrent_EnsureSeeded_creates_one_row()
    {
        using var services = Services();
        await services.GetRequiredService<TatlDbContext>().Database.MigrateAsync();
        var tenant = TenantId.Parse("github:1");
        var results = await Task.WhenAll(Enumerable.Range(0, 8).Select(async _ =>
        {
            using var scope = services.CreateScope();
            return await new PostgresOutputTypeRepository(scope.ServiceProvider.GetRequiredService<TatlDbContext>()).EnsureSeeded(tenant, "Meeting", "x", default);
        }));
        Assert.Single(results.Select(r => r.Id).Distinct());
        using var check = services.CreateScope();
        Assert.Single(await new PostgresOutputTypeRepository(check.ServiceProvider.GetRequiredService<TatlDbContext>()).List(tenant, default));
    }

    [Fact]
    public async Task Recording_type_id_is_nullable_settable_and_blocks_the_delete_of_its_type_while_waiting()
    {
        var (repo, tenant, recording) = await Seeded();
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        var column = await db.Database.SqlQuery<string>($"SELECT is_nullable AS \"Value\" FROM information_schema.columns WHERE table_name = 'recordings' AND column_name = 'type_id'").SingleAsync();
        Assert.Equal("YES", column);

        var types = new PostgresOutputTypeRepository(db);
        var type = await types.Add(tenant, "Call", "x", default);
        Assert.Null((await repo.Get(tenant, recording.Id, default))!.TypeId);
        await repo.UpdateMetadata(tenant, recording.Id, new RecordingPatch(null, false, null, null, null, null, type.Id), default);
        Assert.Equal(type.Id, (await repo.Get(tenant, recording.Id, default))!.TypeId);

        await repo.SetState(recording.Id, RecordingState.AwaitingType, null, null, null, default);
        Assert.Equal(new DeleteResult(DeleteOutcome.InUse, 1), await types.Delete(tenant, type.Id, default));
        Assert.True(await repo.TryMarkQueuedForRetry(tenant, recording.Id, default));

        await repo.SetState(recording.Id, RecordingState.Writing, null, null, null, default);
        await repo.UpdateMetadata(tenant, recording.Id, new RecordingPatch(null, false, null, null, null, null, null, true), default);
        Assert.Null((await repo.Get(tenant, recording.Id, default))!.TypeId);
        Assert.Equal(DeleteOutcome.Deleted, (await types.Delete(tenant, type.Id, default)).Outcome);
    }

    [Fact]
    public async Task Processed_mark_survives_a_title_patch_and_a_new_Done_clears_it()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repo = new PostgresRecordingRepository(db);
        var tenant = new TenantId("github", "1");
        var recording = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 10, DateTimeOffset.UtcNow, null, "a", [], [], "", RecordingState.Done, null);
        await repo.Add(recording, default);
        Assert.Null((await repo.Get(tenant, recording.Id, default))!.ProcessedAt);
        await repo.UpdateMetadata(tenant, recording.Id, new RecordingPatch(null, false, null, null, null, null, Processed: true), default);
        Assert.NotNull((await repo.Get(tenant, recording.Id, default))!.ProcessedAt);
        await repo.UpdateMetadata(tenant, recording.Id, new RecordingPatch(null, false, "b", null, null, null), default);
        Assert.NotNull((await repo.Get(tenant, recording.Id, default))!.ProcessedAt);
        await repo.SetState(recording.Id, RecordingState.Done, null, null, null, default);
        Assert.Null((await repo.Get(tenant, recording.Id, default))!.ProcessedAt);
    }

    [Fact]
    public async Task Suggestions_query_matches_the_fake_on_a_seeded_set()
    {
        using var services = Services();
        var db = services.GetRequiredService<TatlDbContext>();
        await db.Database.MigrateAsync();
        var repo = new PostgresRecordingRepository(db);
        var t0 = new DateTimeOffset(2026, 10, 1, 9, 0, 0, TimeSpan.Zero);
        var mine = TenantId.Parse("github:1");
        var seeded = new[]
        {
            Rec(mine, t0, ["Ann"], ["weekly"]), Rec(mine, t0.AddDays(1), ["ann", "Bob"], ["weekly", "sales"]),
            Rec(mine, t0.AddDays(2), ["Ann"], []), Rec(TenantId.Parse("github:2"), t0, ["Zed"], ["secret"]),
        };
        foreach (var r in seeded) await repo.Add(r, default);
        var actual = await repo.Suggestions(mine, default);
        var expected = Suggestions.Of(seeded.Where(r => r.Tenant == mine));
        Assert.Equal(expected.Tags, actual.Tags);
        Assert.Equal(expected.Attendees, actual.Attendees);
        Assert.Equal(["weekly", "sales"], actual.Tags.Select(t => t.Value));
        Assert.Equal(new Suggestion("Ann", 3, t0.AddDays(2)), actual.Attendees[0]);

        static Recording Rec(TenantId tenant, DateTimeOffset at, string[] attendees, string[] tags) =>
            new(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 1, at, null, "t", attendees, tags, "nl-NL", RecordingState.Uploaded, null);
    }
}
