using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Worker.Tests;

public class WorkerTests
{
    private sealed class Jobs : IJobQueue
    {
        public readonly Queue<Lease> Waiting = new();
        public string? Completed, Failed;
        public DateTimeOffset? Deferred;
        public int Released, Renewed;
        public Task<bool> Enqueue(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(true);
        public Task Renew(Lease l, TimeSpan d, CancellationToken ct) { Interlocked.Increment(ref Renewed); return Task.CompletedTask; }
        public Task Release(Lease l, CancellationToken ct) { Released++; return Task.CompletedTask; }
        public Task<Lease?> Lease(TimeSpan d, CancellationToken ct) => Task.FromResult(Waiting.TryDequeue(out var l) ? l : null);
        public Task Defer(Lease l, DateTimeOffset notBefore, CancellationToken ct) { Deferred = notBefore; return Task.CompletedTask; }
        public Task Complete(Lease l, CancellationToken ct) { Completed = "yes"; return Task.CompletedTask; }
        public Task Fail(Lease l, string reason, CancellationToken ct) { Failed = reason; return Task.CompletedTask; }
    }

    private sealed class Repo : IRecordingRepository
    {
        public Task<bool> Delete(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(false);
        public Task<PartOutcome> AddPart(TenantId t, Guid id, int number, string fileName, string contentType, long sizeBytes, CancellationToken ct) => throw new NotSupportedException();
        public Task CompletePart(TenantId t, Guid id, int number, CancellationToken ct) => throw new NotSupportedException();
        public Task<PartOutcome> SetPartOrder(TenantId t, Guid id, IReadOnlyList<int> numbers, CancellationToken ct) => throw new NotSupportedException();
        public Task<IReadOnlyList<RecordingPart>> Parts(TenantId t, Guid id, CancellationToken ct) => Task.FromResult<IReadOnlyList<RecordingPart>>([]);
        public Recording? Item;
    public Task<int> RenameLabel(TenantId t, LabelKind kind, string from, string to, CancellationToken ct) => throw new NotSupportedException();
        public Task<int> DeleteLabel(TenantId t, LabelKind kind, string value, CancellationToken ct) => throw new NotSupportedException();
        public Task<Suggestions> Suggestions(TenantId t, CancellationToken ct) => throw new NotSupportedException();
        public Task Add(Recording r, CancellationToken ct) => Task.CompletedTask;
        public Task<Recording?> Get(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(Item is { } r && r.Tenant == t ? r : null);
        public Task<IReadOnlyList<Recording>> List(TenantId t, CancellationToken ct) => Task.FromResult<IReadOnlyList<Recording>>([]);
        public Task<IReadOnlyList<(TenantId Tenant, Guid Id, RecordingState State)>> ListStates(IReadOnlyCollection<TenantId> tenants, CancellationToken ct) => Task.FromResult<IReadOnlyList<(TenantId, Guid, RecordingState)>>([]);
        public Task<bool> UpdateMetadata(TenantId t, Guid id, RecordingPatch p, CancellationToken ct) => Task.FromResult(true);
        public Task<bool> SetState(Guid id, RecordingState s, string? reason, double? detail, RecordingState? expected, CancellationToken ct)
        {
            if (Item is null) return Task.FromResult(false);
            Item = Item with { State = s, FailureReason = reason, FailureDetail = detail }; return Task.FromResult(true);
        }
        public Task QueueUploaded(Recording r, CancellationToken ct) => Task.CompletedTask;
        public Task<bool> TryMarkQueuedForRetry(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(false);
        public Task<int> RequeueForCorrection(TenantId t, CancellationToken ct) => Task.FromResult(0);
        public Task<bool?> ConfirmDetails(TenantId t, Guid id, CancellationToken ct) => Task.FromResult<bool?>(null);
        public Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct) => Task.FromResult(0);
    }

    private sealed class NoSteps : IStepStore, IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public Task<StepRecord?> Get(TenantId t, Guid id, string s, CancellationToken ct) => Task.FromResult<StepRecord?>(null);
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) => Task.CompletedTask;
        public Task Write(TenantId t, Guid id, string n, Stream c, CancellationToken ct) => Task.CompletedTask;
        public Task<Stream?> OpenRead(TenantId t, Guid id, string n, CancellationToken ct) => Task.FromResult<Stream?>(null);
        public string LocalPath(TenantId t, Guid id, string n) => n;
        public string TempPath(TenantId t, Guid id, string n) => n + ".tmp";
    }

    private sealed class Boom : IPipelineStep
    {
        public string Name => "boom";
        public RecordingState RunningState => RecordingState.Converting;
        public Task<string> Fingerprint(StepContext ctx) => Task.FromResult("f");
        public Task<StepResult> Run(StepContext ctx) => throw new InvalidOperationException("boom");
    }

    private sealed class Blocked(FailureCode code) : IPipelineStep
    {
        public string Name => "blocked";
        public RecordingState RunningState => RecordingState.Correcting;
        public Task<string> Fingerprint(StepContext ctx) => Task.FromResult("f");
        public Task<StepResult> Run(StepContext ctx) => throw new PipelineBlocked(code, "detail");
    }

    private sealed class Hang : IPipelineStep
    {
        public string Name => "hang";
        public RecordingState RunningState => RecordingState.Transcribing;
        public Task<string> Fingerprint(StepContext ctx) => Task.FromResult("f");
        public async Task<StepResult> Run(StepContext ctx)
        {
            await Task.Delay(Timeout.Infinite, ctx.Ct);
            return null!;
        }
    }

    private sealed class Pauses : IPipelineStep
    {
        public string Name => "pause";
        public RecordingState RunningState => RecordingState.Writing;
        public Task<string> Fingerprint(StepContext ctx) => Task.FromResult("f");
        public Task<StepResult> Run(StepContext ctx) => Task.FromResult(new StepResult("x", RecordingState.AwaitingAnswers));
    }

    private TimeSpan renew = TimeSpan.FromMinutes(5);

    private (Worker, Jobs, Repo) Setup(params IPipelineStep[] steps)
    {
        var tenant = TenantId.Parse("github:1");
        var recording = new Recording(Guid.NewGuid(), tenant, "a", "a", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.Queued, null);
        var jobs = new Jobs();
        jobs.Waiting.Enqueue(new Lease(Guid.NewGuid(), Guid.NewGuid(), tenant, recording.Id));
        var repo = new Repo { Item = recording };
        var none = new NoSteps();
        var services = new ServiceCollection()
            .AddSingleton<IJobQueue>(jobs).AddSingleton<IRecordingRepository>(repo)
            .AddSingleton<IStepStore>(none).AddSingleton<IArtifactStore>(none)
            .AddScoped(_ => new PipelineRunner(steps, none, none, repo)).BuildServiceProvider();
        return (new Worker(services.GetRequiredService<IServiceScopeFactory>(), NullLogger<Worker>.Instance) { RenewInterval = renew }, jobs, repo);
    }

    [Fact]
    public async Task Completes_the_job_when_the_pipeline_succeeds()
    {
        var (worker, jobs, repo) = Setup();
        Assert.True(await worker.ProcessOne(default));
        Assert.Equal("yes", jobs.Completed);
        Assert.Equal(RecordingState.Done, repo.Item!.State);
        Assert.False(await worker.ProcessOne(default));
    }

    private sealed class DeletesRecording(Func<Repo> repo) : IPipelineStep
    {
        public string Name => "delete";
        public RecordingState RunningState => RecordingState.Converting;
        public Task<string> Fingerprint(StepContext ctx) => Task.FromResult("f");
        public Task<StepResult> Run(StepContext ctx) { repo().Item = null; return Task.FromResult(new StepResult("x")); }
    }

    [Fact]
    public async Task A_step_that_ends_after_a_delete_writes_nothing_and_the_loop_survives()
    {
        Repo? repo = null;
        var (worker, jobs, r) = Setup(new DeletesRecording(() => repo!));
        repo = r;
        Assert.True(await worker.ProcessOne(default));
        Assert.Null(r.Item);
        Assert.Equal("yes", jobs.Completed);
        Assert.Null(jobs.Failed);
    }

    [Fact]
    public async Task A_paused_pipeline_completes_the_job()
    {
        var (worker, jobs, repo) = Setup(new Pauses());
        await worker.ProcessOne(default);
        Assert.Equal("yes", jobs.Completed);
        Assert.Null(jobs.Failed);
        Assert.Null(jobs.Deferred);
        Assert.Equal(RecordingState.AwaitingAnswers, repo.Item!.State);
    }

    [Fact]
    public async Task Fails_the_job_with_the_reason_when_a_step_throws()
    {
        var (worker, jobs, repo) = Setup(new Boom());
        await worker.ProcessOne(default);
        Assert.Equal("internal", jobs.Failed);
        Assert.Equal(RecordingState.Failed, repo.Item!.State);
    }

    [Fact]
    public async Task A_quota_block_defers_the_job_by_an_hour()
    {
        var (worker, jobs, repo) = Setup(new Blocked(FailureCode.ClaudeQuota));
        await worker.ProcessOne(default);
        Assert.Null(jobs.Failed);
        Assert.InRange(jobs.Deferred!.Value - DateTimeOffset.UtcNow, TimeSpan.FromMinutes(59), TimeSpan.FromMinutes(61));
        Assert.Equal(RecordingState.BlockedQuota, repo.Item!.State);
    }

    [Fact]
    public async Task An_auth_block_fails_the_job()
    {
        var (worker, jobs, repo) = Setup(new Blocked(FailureCode.ClaudeAuth));
        await worker.ProcessOne(default);
        Assert.Equal("claude-auth", jobs.Failed);
        Assert.Null(jobs.Deferred);
        Assert.Equal(RecordingState.BlockedAuth, repo.Item!.State);
    }

    [Fact]
    public async Task Stopping_releases_the_job_and_leaves_the_state_alone()
    {
        var (worker, jobs, repo) = Setup(new Hang());
        using var stop = new CancellationTokenSource();
        var run = worker.ProcessOne(stop.Token);
        while (repo.Item!.State != RecordingState.Transcribing) await Task.Delay(10);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
        Assert.Equal(1, jobs.Released);
        Assert.Null(jobs.Failed);
        Assert.Equal(RecordingState.Transcribing, repo.Item!.State);
    }

    [Fact]
    public async Task Renews_the_lease_while_a_step_runs()
    {
        renew = TimeSpan.FromMilliseconds(20);
        var (worker, jobs, _) = Setup(new Hang());
        using var stop = new CancellationTokenSource();
        var run = worker.ProcessOne(stop.Token);
        while (jobs.Renewed < 2) await Task.Delay(10);
        stop.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
    }
}
