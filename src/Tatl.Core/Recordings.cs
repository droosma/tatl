namespace Tatl.Core;

public enum RecordingState { Uploaded, Queued, Converting, Transcribing, Correcting, Done, Failed, BlockedAuth, BlockedQuota, Summarizing, AwaitingAnswers, Finalizing, AwaitingDetails, AwaitingType }

public sealed record Recording(Guid Id, TenantId Tenant, string FileName, string ContentType, long SizeBytes,
    DateTimeOffset UploadedAt, DateTimeOffset? RecordedAt, string Title, IReadOnlyList<string> Attendees,
    IReadOnlyList<string> Tags, string Locales, RecordingState State, string? FailureReason,
    double? FailureDetail = null, bool DetailsConfirmed = true, Guid? TypeId = null);

/// <summary>Every method takes the tenant. A recording of another tenant is never returned or changed.</summary>
public interface IRecordingRepository
{
    Task Add(Recording recording, CancellationToken ct);
    Task<Recording?> Get(TenantId tenant, Guid id, CancellationToken ct);
    Task<IReadOnlyList<Recording>> List(TenantId tenant, CancellationToken ct);

    /// <summary>The id and state of every recording of the given tenants, in one cheap query. Used by the live socket.</summary>
    Task<IReadOnlyList<(TenantId Tenant, Guid Id, RecordingState State)>> ListStates(IReadOnlyCollection<TenantId> tenants, CancellationToken ct);

    /// <summary>Writes only title, recorded-at, attendees, tags and locales. Null fields of the patch stay as they are. False when the recording is not found.</summary>
    Task<bool> UpdateMetadata(TenantId tenant, Guid id, RecordingPatch patch, CancellationToken ct);

    /// <summary>Writes only state, failure reason and failure detail. With <paramref name="expected"/> it changes nothing unless the state still matches. False when nothing changed.</summary>
    Task<bool> SetState(Guid id, RecordingState state, string? reason, double? detail, RecordingState? expected, CancellationToken ct);

    /// <summary>Sets Queued and enqueues a job in one transaction.</summary>
    Task QueueUploaded(Recording recording, CancellationToken ct);

    /// <summary>
    /// Conditional update plus enqueue in one transaction. Allowed from Failed, or from Uploaded, Queued, AwaitingDetails, AwaitingType, Converting, Transcribing, Correcting, Summarizing, AwaitingAnswers, Finalizing or Done
    /// when no live job exists. BlockedAuth counts as Failed. BlockedQuota clears the not-before time of its waiting job. False when not allowed; concurrent calls give one true.
    /// </summary>
    Task<bool> TryMarkQueuedForRetry(TenantId tenant, Guid id, CancellationToken ct);

    /// <summary>Sets DetailsConfirmed. Queues the job when the state is AwaitingDetails. Null when not found.</summary>
    Task<bool?> ConfirmDetails(TenantId tenant, Guid id, CancellationToken ct);

    /// <summary>Confirms and queues AwaitingDetails recordings uploaded before <paramref name="before"/>. Returns the count.</summary>
    Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct);

    /// <summary>Queues BlockedAuth recordings and Done recordings with no Correct step record, in one transaction. Returns the count.</summary>
    Task<int> RequeueForCorrection(TenantId tenant, CancellationToken ct);

    /// <summary>Deletes the recording, its job and its step rows. False when not found for this tenant.</summary>
    Task<bool> Delete(TenantId tenant, Guid id, CancellationToken ct);
}

/// <summary>Reads one output type of a tenant. Null when it does not exist (any more).</summary>
public interface IOutputTypeReader
{
    Task<OutputType?> Get(TenantId tenant, Guid id, CancellationToken ct);
}

public interface IArtifactStore
{
    Task Write(TenantId tenant, Guid recordingId, string name, Stream content, CancellationToken ct);
    Task<Stream?> OpenRead(TenantId tenant, Guid recordingId, string name, CancellationToken ct);
    string LocalPath(TenantId tenant, Guid recordingId, string name); // for ffmpeg

    /// <summary>A unique temp file in the artifact folder: <c>&lt;dir&gt;/&lt;name&gt;.&lt;guid&gt;.tmp</c>. Same volume as the artifact, so a rename is atomic.</summary>
    string TempPath(TenantId tenant, Guid recordingId, string name);

    /// <summary>Deletes every artifact of the recording. No error when the folder does not exist.</summary>
    Task DeleteAll(TenantId tenant, Guid recordingId, CancellationToken ct);
}

public interface IRecordingEvents
{
    Task UploadCompleted(Recording recording, CancellationToken ct);
}

public sealed class NoopRecordingEvents : IRecordingEvents
{
    public Task UploadCompleted(Recording recording, CancellationToken ct) => Task.CompletedTask;
}
