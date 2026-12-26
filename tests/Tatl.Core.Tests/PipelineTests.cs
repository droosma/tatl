using System.Collections.Concurrent;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Core.Tests;

public class PipelineTests
{
    private sealed class Repo : IRecordingRepository
    {
        public Task<bool> Delete(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(false);
        public Task<PartOutcome> AddPart(TenantId t, Guid id, int number, string fileName, string contentType, long sizeBytes, CancellationToken ct) => throw new NotSupportedException();
        public Task CompletePart(TenantId t, Guid id, int number, CancellationToken ct) => throw new NotSupportedException();
        public Task<PartOutcome> SetPartOrder(TenantId t, Guid id, IReadOnlyList<int> numbers, CancellationToken ct) => throw new NotSupportedException();
        public Task<IReadOnlyList<RecordingPart>> Parts(TenantId t, Guid id, CancellationToken ct) => Task.FromResult<IReadOnlyList<RecordingPart>>([]);
        public readonly ConcurrentDictionary<Guid, Recording> Items = new();
    public Task<int> RenameLabel(TenantId t, LabelKind kind, string from, string to, CancellationToken ct) => throw new NotSupportedException();
        public Task<int> DeleteLabel(TenantId t, LabelKind kind, string value, CancellationToken ct) => throw new NotSupportedException();
        public Task<Suggestions> Suggestions(TenantId t, CancellationToken ct) => throw new NotSupportedException();
        public readonly List<RecordingState> States = [];
        public Task Add(Recording r, CancellationToken ct) { Items[r.Id] = r; return Task.CompletedTask; }
        public Task<Recording?> Get(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(Items.TryGetValue(id, out var r) && r.Tenant == t ? r : null);
        public Task<IReadOnlyList<Recording>> List(TenantId t, CancellationToken ct) => Task.FromResult<IReadOnlyList<Recording>>([.. Items.Values]);
        public Task<IReadOnlyList<(TenantId Tenant, Guid Id, RecordingState State)>> ListStates(IReadOnlyCollection<TenantId> tenants, CancellationToken ct) =>
            Task.FromResult<IReadOnlyList<(TenantId, Guid, RecordingState)>>([.. Items.Values.Where(r => tenants.Contains(r.Tenant)).Select(r => (r.Tenant, r.Id, r.State))]);
        public readonly List<RecordingPatch> Patches = [];
        public Task<bool> UpdateMetadata(TenantId t, Guid id, RecordingPatch p, CancellationToken ct) { Patches.Add(p); return Task.FromResult(true); }
        public Task<bool> SetState(Guid id, RecordingState s, string? reason, double? detail, RecordingState? expected, CancellationToken ct)
        {
            if (expected is { } e && Items[id].State != e) return Task.FromResult(false);
            Items[id] = Items[id] with { State = s, FailureReason = reason, FailureDetail = detail }; States.Add(s); return Task.FromResult(true);
        }
        public Task QueueUploaded(Recording r, CancellationToken ct) => SetState(r.Id, RecordingState.Queued, null, null, null, ct);
        public Task<bool> TryMarkQueuedForRetry(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(false);
        public Task<int> RequeueForCorrection(TenantId t, CancellationToken ct) => Task.FromResult(0);
        public Task<bool?> ConfirmDetails(TenantId t, Guid id, CancellationToken ct)
        {
            if (!Items.TryGetValue(id, out var r) || r.Tenant != t) return Task.FromResult<bool?>(null);
            Items[id] = r with { DetailsConfirmed = true, State = r.State == RecordingState.AwaitingDetails ? RecordingState.Queued : r.State };
            return Task.FromResult<bool?>(r.State == RecordingState.AwaitingDetails);
        }
        public Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct) => Task.FromResult(0);
    }

    private sealed class Steps : IStepStore
    {
        public readonly Dictionary<string, StepRecord> Items = new();
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Items.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Items[r.Step] = r; return Task.CompletedTask; }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public int Deletes;
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) { Deletes++; Names.Clear(); return Task.CompletedTask; }
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) { Names.RemoveWhere(n => n.StartsWith(prefix)); return Task.CompletedTask; }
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
        public Exception? Throw;
        public Action? OnRun;
        public RecordingState? WaitIn;
        public bool Unchanged;
        public string? SeenLocales;
        public bool Applicable = true;
        public int FingerprintCalls;
        public Task<bool> Applies(StepContext ctx) => Task.FromResult(Applicable);
        public string Name => name;
        public RecordingState RunningState => state;
        public Task<string> Fingerprint(StepContext ctx) { FingerprintCalls++; return Task.FromResult(Fingerprint1); }
        public async Task<StepResult> Run(StepContext ctx)
        {
            calls.Add(name);
            SeenLocales = ctx.Recording.Locales;
            OnRun?.Invoke();
            if (Throw is not null) throw Throw;
            await artifacts.Write(ctx.Recording.Tenant, ctx.Recording.Id, name + ".txt", Stream.Null, ctx.Ct);
            return new StepResult(name + ".txt", WaitIn, Unchanged);
        }
    }

    private readonly Repo repo = new();
    private readonly Steps store = new();
    private readonly Artifacts artifacts = new();
    private readonly List<string> calls = [];
    private readonly Step a, b;
    private readonly Recording recording = new(Guid.NewGuid(), TenantId.Parse("github:1"), "a.m4a", "audio/mp4", 1,
        DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.Queued, null);

    public PipelineTests()
    {
        a = new Step("a", RecordingState.Converting, artifacts, calls);
        b = new Step("b", RecordingState.Transcribing, artifacts, calls);
        repo.Items[recording.Id] = recording;
    }

    private Task Run() => new PipelineRunner([a, b], store, artifacts, repo).Run(repo.Items[recording.Id], default);

    [Fact]
    public async Task A_step_with_an_unchanged_result_does_not_force_the_later_steps_to_run()
    {
        await Run();
        a.Fingerprint1 = "v2";
        a.Unchanged = true;
        calls.Clear();
        await Run();
        Assert.Equal(["a"], calls); // b is still valid
        a.Fingerprint1 = "v3";
        a.Unchanged = false;
        calls.Clear();
        await Run();
        Assert.Equal(["a", "b"], calls);
    }

    [Fact]
    public async Task The_Processed_mark_comes_back_unless_the_output_step_ran()
    {
        repo.Items[recording.Id] = recording with { ProcessedAt = DateTimeOffset.UtcNow };
        await Run();
        Assert.Equal(true, Assert.Single(repo.Patches).Processed);
        repo.Patches.Clear();
        var output = new Step(PipelineSteps.Output, RecordingState.Writing, artifacts, calls);
        await new PipelineRunner([output], store, artifacts, repo).Run(repo.Items[recording.Id], default);
        Assert.Empty(repo.Patches);
    }

    [Fact]
    public async Task Every_step_run_is_measured_with_outcome_and_reason()
    {
        using var capture = new MeterCapture();
        using var spans = new System.Diagnostics.ActivityListener
        {
            ShouldListenTo = src => src.Name == "Tatl",
            Sample = (ref System.Diagnostics.ActivityCreationOptions<System.Diagnostics.ActivityContext> _) => System.Diagnostics.ActivitySamplingResult.AllData,
        };
        var stopped = new List<System.Diagnostics.Activity>();
        spans.ActivityStopped = stopped.Add;
        System.Diagnostics.ActivitySource.AddActivityListener(spans);

        await Run();                                                  // a ok, b ok
        await Run();                                                  // a skipped, b skipped
        b.Fingerprint1 = "v2";
        b.Throw = new PipelineFailure(FailureCode.SpeechUnavailable, "down");
        await Assert.ThrowsAsync<PipelineFailure>(Run);              // a skipped, b failed
        b.Throw = new PipelineBlocked(FailureCode.ClaudeAuth, "token");
        await Assert.ThrowsAsync<PipelineBlocked>(Run);              // a skipped, b blocked

        var rows = capture.Of("tatl.step.duration").Select(m => (m.Tags["step"], m.Tags["outcome"], m.Tags["reason"])).ToList();
        Assert.Equal(
        [
            ("a", "ok", ""), ("b", "ok", ""),
            ("a", "skipped", ""), ("b", "skipped", ""),
            ("a", "skipped", ""), ("b", "failed", FailureCode.SpeechUnavailable.ToReason()),
            ("a", "skipped", ""), ("b", "blocked", FailureCode.ClaudeAuth.ToReason()),
        ], rows);
        capture.AssertNoForbiddenLabels();
        var span = stopped.Last(x => x.GetTagItem("tatl.step") as string == "b");
        Assert.Equal(recording.Id.ToString(), span.GetTagItem("tatl.recording.id"));
        Assert.Equal("blocked", span.GetTagItem("tatl.outcome"));
        Assert.Equal(FailureCode.ClaudeAuth.ToReason(), span.GetTagItem("tatl.reason"));
    }

    [Fact]
    public async Task Reaching_Done_removes_correction_clips_only()
    {
        artifacts.Names.UnionWith(["clip.corrections.2.wav", "clip.speakers.2.wav", "audio.wav"]);
        await Run();
        Assert.DoesNotContain("clip.corrections.2.wav", artifacts.Names);
        Assert.Contains("clip.speakers.2.wav", artifacts.Names);
        Assert.Contains("audio.wav", artifacts.Names);
    }

    [Fact]
    public async Task First_run_calls_every_step_and_ends_Done()
    {
        await Run();
        Assert.Equal(["a", "b"], calls);
        Assert.Equal([RecordingState.Converting, RecordingState.Transcribing, RecordingState.Done], repo.States);
    }

    [Fact]
    public async Task A_recording_deleted_during_a_step_stops_the_run_and_clears_its_artifacts()
    {
        a.OnRun = () => repo.Items.TryRemove(recording.Id, out _);
        await Run();
        Assert.Equal(["a"], calls);
        Assert.Equal(1, artifacts.Deletes);
        Assert.Empty(artifacts.Names);
        Assert.Empty(store.Items);
        Assert.DoesNotContain(RecordingState.Done, repo.States);
    }

    [Fact]
    public async Task A_recording_deleted_before_a_step_runs_nothing()
    {
        var stale = repo.Items[recording.Id];
        repo.Items.TryRemove(recording.Id, out _);
        await new PipelineRunner([a, b], store, artifacts, repo).Run(stale, default);
        Assert.Empty(calls);
        Assert.Empty(repo.States);
    }

    [Fact]
    public async Task A_step_that_does_not_apply_is_skipped_without_record_or_state_change()
    {
        a.Applicable = false;
        await Run();
        Assert.Equal(["b"], calls);
        Assert.Equal(0, a.FingerprintCalls);
        Assert.Null(await store.Get(recording.Tenant, recording.Id, "a", default));
        Assert.Equal([RecordingState.Transcribing, RecordingState.Done], repo.States);
    }

    [Fact]
    public async Task A_step_that_stops_applying_keeps_its_old_record_and_artifact()
    {
        await Run();
        a.Applicable = false;
        calls.Clear();
        await Run();
        Assert.Empty(calls);
        Assert.NotNull(await store.Get(recording.Tenant, recording.Id, "a", default));
        Assert.Contains("a.txt", artifacts.Names);
    }

    [Fact]
    public async Task A_step_that_waits_pauses_the_recording_and_the_next_run_resumes_there()
    {
        b.WaitIn = RecordingState.AwaitingAnswers;
        var c = new Step("c", RecordingState.Correcting, artifacts, calls);
        Task RunAbc() => new PipelineRunner([a, b, c], store, artifacts, repo).Run(repo.Items[recording.Id], default);
        await RunAbc();
        Assert.Equal(["a", "b"], calls);
        Assert.Equal(RecordingState.AwaitingAnswers, repo.Items[recording.Id].State);
        Assert.NotNull(await store.Get(recording.Tenant, recording.Id, "a", default));
        Assert.Null(await store.Get(recording.Tenant, recording.Id, "b", default));

        calls.Clear();
        b.WaitIn = null;
        await RunAbc();
        Assert.Equal(["b", "c"], calls);
        Assert.Equal(RecordingState.Done, repo.Items[recording.Id].State);
    }

    [Fact]
    public async Task After_a_confirm_the_next_run_skips_Convert_and_runs_Transcribe()
    {
        b.WaitIn = RecordingState.AwaitingDetails;
        await Run();
        Assert.Equal(["a", "b"], calls);
        Assert.Equal(RecordingState.AwaitingDetails, repo.Items[recording.Id].State);

        calls.Clear();
        b.WaitIn = null;
        await repo.ConfirmDetails(recording.Tenant, recording.Id, default);
        Assert.Equal(RecordingState.Queued, repo.Items[recording.Id].State);
        await Run();
        Assert.Equal(["b"], calls);
        Assert.Equal(RecordingState.Done, repo.Items[recording.Id].State);
    }

    [Fact]
    public async Task A_step_reads_the_locales_fresh_and_the_state_writes_keep_the_edit()
    {
        a.OnRun = () => repo.Items[recording.Id] = repo.Items[recording.Id] with { Locales = "en-US" }; // a PATCH while step a runs
        await Run();
        Assert.Equal("en-US", b.SeenLocales);
        Assert.Equal(("en-US", RecordingState.Done), (repo.Items[recording.Id].Locales, repo.Items[recording.Id].State));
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
        b.Throw = new InvalidOperationException("boom");
        await Assert.ThrowsAsync<InvalidOperationException>(Run);
        var failed = repo.Items[recording.Id];
        Assert.Equal(RecordingState.Failed, failed.State);
        Assert.Equal("internal", failed.FailureReason);

        calls.Clear();
        b.Throw = null;
        await Run();
        Assert.Equal(["b"], calls);
        Assert.Null(repo.Items[recording.Id].FailureReason);
    }

    [Theory]
    [InlineData(FailureCode.ClaudeAuth, RecordingState.BlockedAuth, "claude-auth")]
    [InlineData(FailureCode.ClaudeNotConfigured, RecordingState.BlockedAuth, "claude-not-configured")]
    [InlineData(FailureCode.ClaudeQuota, RecordingState.BlockedQuota, "claude-quota")]
    public async Task Blocked_step_sets_the_blocked_state_and_keeps_earlier_records(FailureCode code, RecordingState state, string reason)
    {
        b.Throw = new PipelineBlocked(code, "detail");
        await Assert.ThrowsAsync<PipelineBlocked>(Run);
        Assert.Equal((state, reason), (repo.Items[recording.Id].State, repo.Items[recording.Id].FailureReason));
        Assert.NotNull(await store.Get(recording.Tenant, recording.Id, "a", default));
    }

    [Fact]
    public async Task Claude_failed_gives_Failed()
    {
        b.Throw = new PipelineFailure(FailureCode.ClaudeFailed, "detail");
        await Assert.ThrowsAsync<PipelineFailure>(Run);
        Assert.Equal((RecordingState.Failed, "claude-failed"), (repo.Items[recording.Id].State, repo.Items[recording.Id].FailureReason));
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
    public async Task UploadCompleted_sets_Queued()
    {
        var uploaded = recording with { State = RecordingState.Uploaded };
        repo.Items[uploaded.Id] = uploaded;
        await new QueueingRecordingEvents(repo).UploadCompleted(uploaded, default);
        Assert.Equal(RecordingState.Queued, repo.Items[uploaded.Id].State);
    }

    [Fact]
    public async Task A_timeout_fails_the_recording_with_speech_unavailable()
    {
        a.Throw = new TaskCanceledException("timeout");
        await Assert.ThrowsAsync<TaskCanceledException>(Run);
        Assert.Equal(RecordingState.Failed, repo.Items[recording.Id].State);
        Assert.Equal("speech-unavailable", repo.Items[recording.Id].FailureReason);
    }

    [Fact]
    public async Task Cancellation_by_the_worker_token_leaves_the_state_alone()
    {
        using var cts = new CancellationTokenSource();
        a.Throw = new OperationCanceledException(cts.Token);
        cts.Cancel();
        await Assert.ThrowsAsync<OperationCanceledException>(() => new PipelineRunner([a, b], store, artifacts, repo).Run(repo.Items[recording.Id], cts.Token));
        Assert.Equal(RecordingState.Converting, repo.Items[recording.Id].State);
    }
}
