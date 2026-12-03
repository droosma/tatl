using System.Collections.Concurrent;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Core.Tests;

public class PipelineTests
{
    private sealed class Repo : IRecordingRepository
    {
        public readonly ConcurrentDictionary<Guid, Recording> Items = new();
        public readonly List<RecordingState> States = [];
        public Task Add(Recording r, CancellationToken ct) { Items[r.Id] = r; return Task.CompletedTask; }
        public Task<Recording?> Get(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(Items.TryGetValue(id, out var r) && r.Tenant == t ? r : null);
        public Task<IReadOnlyList<Recording>> List(TenantId t, CancellationToken ct) => Task.FromResult<IReadOnlyList<Recording>>([.. Items.Values]);
        public Task Update(Recording r, CancellationToken ct) { Items[r.Id] = r; States.Add(r.State); return Task.CompletedTask; }
    }

    private sealed class Steps : IStepStore
    {
        public readonly Dictionary<string, StepRecord> Items = new();
        public Task<StepRecord?> Get(Guid id, string step, CancellationToken ct) => Task.FromResult(Items.GetValueOrDefault(step));
        public Task Put(StepRecord r, CancellationToken ct) { Items[r.Step] = r; return Task.CompletedTask; }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public readonly HashSet<string> Names = [];
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { Names.Add(name); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) =>
            Task.FromResult<Stream?>(Names.Contains(name) ? new MemoryStream() : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    private sealed class Step(string name, RecordingState state, Artifacts artifacts, List<string> calls) : IPipelineStep
    {
        public string Fingerprint1 = "v1";
        public bool Throw;
        public string Name => name;
        public RecordingState RunningState => state;
        public Task<string> Fingerprint(StepContext ctx) => Task.FromResult(Fingerprint1);
        public async Task<StepResult> Run(StepContext ctx)
        {
            calls.Add(name);
            if (Throw) throw new InvalidOperationException("boom");
            await artifacts.Write(ctx.Recording.Tenant, ctx.Recording.Id, name + ".txt", Stream.Null, ctx.Ct);
            return new StepResult(name + ".txt");
        }
    }

    private readonly Repo repo = new();
    private readonly Steps store = new();
    private readonly Artifacts artifacts = new();
    private readonly List<string> calls = [];
    private readonly Step a, b;
    private readonly Recording recording = new(Guid.NewGuid(), new TenantId("github:1"), "a.m4a", "audio/mp4", 1,
        DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.Queued, null);

    public PipelineTests()
    {
        a = new Step("a", RecordingState.Converting, artifacts, calls);
        b = new Step("b", RecordingState.Transcribing, artifacts, calls);
        repo.Items[recording.Id] = recording;
    }

    private Task Run() => new PipelineRunner([a, b], store, artifacts, repo).Run(repo.Items[recording.Id], default);

    [Fact]
    public async Task First_run_calls_every_step_and_ends_Done()
    {
        await Run();
        Assert.Equal(["a", "b"], calls);
        Assert.Equal([RecordingState.Converting, RecordingState.Transcribing, RecordingState.Done], repo.States);
    }

    [Fact]
    public async Task Rerun_with_same_fingerprints_skips_all_steps()
    {
        await Run();
        calls.Clear();
        await Run();
        Assert.Empty(calls);
        Assert.Equal(RecordingState.Done, repo.Items[recording.Id].State);
    }

    [Fact]
    public async Task Failed_step_sets_Failed_with_reason_and_retry_resumes_there()
    {
        b.Throw = true;
        await Assert.ThrowsAsync<InvalidOperationException>(Run);
        var failed = repo.Items[recording.Id];
        Assert.Equal(RecordingState.Failed, failed.State);
        Assert.Equal("internal", failed.FailureReason);

        calls.Clear();
        b.Throw = false;
        await Run();
        Assert.Equal(["b"], calls);
        Assert.Null(repo.Items[recording.Id].FailureReason);
    }

    [Fact]
    public async Task Changed_fingerprint_reruns_that_step_and_the_steps_after_it()
    {
        await Run();
        calls.Clear();
        a.Fingerprint1 = "v2";
        await Run();
        Assert.Equal(["a", "b"], calls);
    }

    [Fact]
    public async Task Missing_artifact_runs_the_step_again()
    {
        await Run();
        calls.Clear();
        artifacts.Names.Remove("b.txt");
        await Run();
        Assert.Equal(["b"], calls);
    }

    [Fact]
    public async Task UploadCompleted_sets_Queued_and_enqueues()
    {
        var jobs = new Jobs();
        var uploaded = recording with { State = RecordingState.Uploaded };
        repo.Items[uploaded.Id] = uploaded;
        await new QueueingRecordingEvents(repo, jobs).UploadCompleted(uploaded, default);
        Assert.Equal(RecordingState.Queued, repo.Items[uploaded.Id].State);
        Assert.Equal([uploaded.Id], jobs.Enqueued);
    }

    private sealed class Jobs : IJobQueue
    {
        public readonly List<Guid> Enqueued = [];
        public Task Enqueue(TenantId t, Guid id, CancellationToken ct) { Enqueued.Add(id); return Task.CompletedTask; }
        public Task<Lease?> Lease(TimeSpan d, CancellationToken ct) => Task.FromResult<Lease?>(null);
        public Task Complete(Lease l, CancellationToken ct) => Task.CompletedTask;
        public Task Fail(Lease l, string r, CancellationToken ct) => Task.CompletedTask;
    }
}
