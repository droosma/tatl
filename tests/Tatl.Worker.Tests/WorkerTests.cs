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
        public Task Enqueue(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task<Lease?> Lease(TimeSpan d, CancellationToken ct) => Task.FromResult(Waiting.TryDequeue(out var l) ? l : null);
        public Task Complete(Lease l, CancellationToken ct) { Completed = "yes"; return Task.CompletedTask; }
        public Task Fail(Lease l, string reason, CancellationToken ct) { Failed = reason; return Task.CompletedTask; }
    }

    private sealed class Repo : IRecordingRepository
    {
        public Recording? Item;
        public Task Add(Recording r, CancellationToken ct) => Task.CompletedTask;
        public Task<Recording?> Get(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(Item is { } r && r.Tenant == t ? r : null);
        public Task<IReadOnlyList<Recording>> List(TenantId t, CancellationToken ct) => Task.FromResult<IReadOnlyList<Recording>>([]);
        public Task Update(Recording r, CancellationToken ct) { Item = r; return Task.CompletedTask; }
    }

    private sealed class NoSteps : IStepStore, IArtifactStore
    {
        public Task<StepRecord?> Get(Guid id, string s, CancellationToken ct) => Task.FromResult<StepRecord?>(null);
        public Task Put(StepRecord r, CancellationToken ct) => Task.CompletedTask;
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

    private static (Worker, Jobs, Repo) Setup(params IPipelineStep[] steps)
    {
        var tenant = new TenantId("github:1");
        var recording = new Recording(Guid.NewGuid(), tenant, "a", "a", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.Queued, null);
        var jobs = new Jobs();
        jobs.Waiting.Enqueue(new Lease(Guid.NewGuid(), Guid.NewGuid(), tenant, recording.Id));
        var repo = new Repo { Item = recording };
        var none = new NoSteps();
        var services = new ServiceCollection()
            .AddSingleton<IJobQueue>(jobs).AddSingleton<IRecordingRepository>(repo)
            .AddSingleton<IStepStore>(none).AddSingleton<IArtifactStore>(none)
            .AddScoped(_ => new PipelineRunner(steps, none, none, repo)).BuildServiceProvider();
        return (new Worker(services.GetRequiredService<IServiceScopeFactory>(), NullLogger<Worker>.Instance), jobs, repo);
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

    [Fact]
    public async Task Fails_the_job_with_the_reason_when_a_step_throws()
    {
        var (worker, jobs, repo) = Setup(new Boom());
        await worker.ProcessOne(default);
        Assert.Equal("internal", jobs.Failed);
        Assert.Equal(RecordingState.Failed, repo.Item!.State);
    }
}
