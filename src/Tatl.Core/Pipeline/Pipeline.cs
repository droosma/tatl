using System.Diagnostics;
using Microsoft.Extensions.Logging;

namespace Tatl.Core.Pipeline;

public sealed record StepContext(Recording Recording, IArtifactStore Artifacts, CancellationToken Ct, IReadOnlyList<RecordingPart>? Parts = null);

public static class PipelineSteps
{
    public const string Correct = "correct";
    public const string Output = "output";
    public const string Finalize = "finalize";
    public const string Speakers = "speakers";
}

/// <summary>A step sets <paramref name="WaitIn"/> to pause the recording for owner input. The runner stores no step record and stops.
/// <paramref name="Unchanged"/>: the artifact that later steps read has the same content as before, so they may skip.</summary>
public sealed record StepResult(string ArtifactName, RecordingState? WaitIn = null, bool Unchanged = false);

public interface IPipelineStep
{
    string Name { get; }
    RecordingState RunningState { get; }

    /// <summary>False: the runner skips the step for this recording. Called before Fingerprint.</summary>
    Task<bool> Applies(StepContext ctx) => Task.FromResult(true);

    /// <summary>A hash over the inputs of the step.</summary>
    Task<string> Fingerprint(StepContext ctx);

    /// <summary>Must write its artifact before it returns.</summary>
    Task<StepResult> Run(StepContext ctx);
}

public sealed record StepRecord(Guid RecordingId, string Step, string Fingerprint, string ArtifactName, DateTimeOffset CompletedAt)
{
    /// <summary>Added to the fingerprint when the owner accepted a truncated transcript. The step stays valid for the same inputs.</summary>
    public const string AcceptedSuffix = "|accepted";
}

public interface IStepStore
{
    Task<StepRecord?> Get(TenantId tenant, Guid recordingId, string step, CancellationToken ct);

    Task Put(TenantId tenant, StepRecord record, CancellationToken ct);
}

/// <summary>A leased job. The token stops a slow worker from completing a job that another worker now holds.</summary>
public sealed record Lease(Guid JobId, Guid Token, TenantId Tenant, Guid RecordingId);

public interface IJobQueue
{
    /// <summary>False when the recording already has a live job (Pending or Leased).</summary>
    Task<bool> Enqueue(TenantId tenant, Guid recordingId, CancellationToken ct);

    /// <summary>The next waiting job, or one whose lease expired. Null when there is none.</summary>
    Task<Lease?> Lease(TimeSpan duration, CancellationToken ct);

    /// <summary>Extends the lease while a long step runs.</summary>
    Task Renew(Lease lease, TimeSpan duration, CancellationToken ct);

    /// <summary>Gives the job back (Pending) so the next lease takes it at once. The attempt does not count.</summary>
    Task Release(Lease lease, CancellationToken ct);

    /// <summary>Gives the job back as Pending, not leased before <paramref name="notBefore"/>. The attempt does not count.</summary>
    Task Defer(Lease lease, DateTimeOffset notBefore, CancellationToken ct);

    Task Complete(Lease lease, CancellationToken ct);

    Task Fail(Lease lease, string reason, CancellationToken ct);
}

/// <summary>
/// Runs the steps in order. A step is skipped when its stored fingerprint matches and its artifact exists.
/// After one step runs, every later step runs too, because its input may have changed.
/// </summary>
public sealed class PipelineRunner(IEnumerable<IPipelineStep> steps, IStepStore store, IArtifactStore artifacts, IRecordingRepository recordings,
    ILogger<PipelineRunner>? logger = null)
{
    private readonly IPipelineStep[] steps = [.. steps];

    public async Task Run(Recording recording, CancellationToken ct)
    {
        var rerun = false;
        var outputRan = false;
        DateTimeOffset? processed = null;
        try
        {
            foreach (var step in steps)
            {
                // Read fresh: a metadata edit (the locales) made since the lease must reach this step.
                if (await recordings.Get(recording.Tenant, recording.Id, ct) is not { } fresh) return;
                recording = fresh;
                processed ??= fresh.ProcessedAt;
                var ctx = new StepContext(recording, artifacts, ct, await recordings.Parts(recording.Tenant, recording.Id, ct));
                if (!await step.Applies(ctx)) continue;
                using var activity = TatlTelemetry.Source.StartActivity("tatl.step");
                activity?.SetTag("tatl.step", step.Name);
                activity?.SetTag("tatl.recording.id", recording.Id.ToString());
                var started = Stopwatch.GetTimestamp();
                string? outcome = "ok"; // null: the worker stopped the run, which is no step result
                var reason = "";
                try
                {
                    var fingerprint = await step.Fingerprint(ctx);
                    if (!rerun && await store.Get(recording.Tenant, recording.Id, step.Name, ct) is { } done && (done.Fingerprint == fingerprint || done.Fingerprint == fingerprint + StepRecord.AcceptedSuffix)
                        && await ArtifactExists(recording, done.ArtifactName, ct))
                    {
                        logger?.LogInformation("Recording {Recording}: step {Step} skipped, artifact {Artifact} is still valid", recording.Id, step.Name, done.ArtifactName);
                        outcome = "skipped";
                        continue;
                    }

                    logger?.LogInformation("Recording {Recording}: step {Step} running", recording.Id, step.Name);
                    recording = await SetState(recording, step.RunningState, null, null, ct);
                    var result = await step.Run(ctx with { Recording = recording });
                    if (await recordings.Get(recording.Tenant, recording.Id, ct) is null)
                    {
                        // Deleted during the step: the step may have written the folder again, so remove it.
                        logger?.LogInformation("Recording {Recording}: deleted while step {Step} ran, stopping", recording.Id, step.Name);
                        await artifacts.DeleteAll(recording.Tenant, recording.Id, CancellationToken.None);
                        return;
                    }

                    if (result.WaitIn is { } wait)
                    {
                        await SetState(recording, wait, null, null, ct);
                        return;
                    }

                    rerun |= !result.Unchanged;
                    outputRan |= step.Name == PipelineSteps.Output;
                    await store.Put(recording.Tenant, new StepRecord(recording.Id, step.Name, fingerprint, result.ArtifactName, DateTimeOffset.UtcNow), ct);
                }
                catch (OperationCanceledException) when (ct.IsCancellationRequested)
                {
                    outcome = null;
                    throw;
                }
                catch (Exception e) when (!(e is OperationCanceledException && ct.IsCancellationRequested))
                {
                    (outcome, reason) = PipelineMetrics.OutcomeOf(e);
                    throw;
                }
                finally
                {
                    if (outcome is not null)
                    {
                        activity?.SetTag("tatl.outcome", outcome);
                        activity?.SetTag("tatl.reason", reason);
                        PipelineMetrics.Step(step.Name, outcome, reason, Stopwatch.GetElapsedTime(started));
                    }
                }
            }

            await artifacts.DeletePrefix(recording.Tenant, recording.Id, ClipKeys.CorrectionsPrefix, ct);
            await SetState(recording, RecordingState.Done, null, null, ct);
            // Done clears the mark "Processed". It stays when no new output was written (a skipped speakers question, #435).
            if (processed is not null && !outputRan) await recordings.UpdateMetadata(recording.Tenant, recording.Id, new RecordingPatch(null, false, null, null, null, null, Processed: true), ct);
        }
        catch (PipelineBlocked b)
        {
            logger?.LogWarning(b, "Recording {Recording}: pipeline blocked", recording.Id);
            await SetState(recording, b.State, b.Code.ToReason(), null, CancellationToken.None);
            throw;
        }
        catch (Exception e) when (!(e is OperationCanceledException && ct.IsCancellationRequested))
        {
            // A cancellation that the worker token did not cause is a timeout: it fails the recording like any other error.
            logger?.LogError(e, "Recording {Recording}: pipeline failed", recording.Id);
            await SetState(recording, RecordingState.Failed, PipelineFailure.ReasonOf(e), (e as TruncatedTranscript)?.Coverage, CancellationToken.None);
            throw;
        }
    }

    private async Task<bool> ArtifactExists(Recording recording, string name, CancellationToken ct)
    {
        await using var stream = await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct);
        return stream is not null;
    }

    private async Task<Recording> SetState(Recording recording, RecordingState state, string? reason, double? detail, CancellationToken ct)
    {
        await recordings.SetState(recording.Id, state, reason, detail, null, ct);
        return recording with { State = state, FailureReason = reason, FailureDetail = detail };
    }
}

public sealed class QueueingRecordingEvents(IRecordingRepository recordings) : IRecordingEvents
{
    public Task UploadCompleted(Recording recording, CancellationToken ct) => recordings.QueueUploaded(recording, ct);
}
