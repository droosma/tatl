namespace Tatl.Core;

public enum RecordingState { Uploaded, Queued, Converting, Transcribing, Correcting, Done, Failed, BlockedAuth, BlockedQuota, Writing, AwaitingAnswers, Finalizing, AwaitingDetails, AwaitingType, AwaitingSpeakers }

public sealed record Recording(Guid Id, TenantId Tenant, string FileName, string ContentType, long SizeBytes,
    DateTimeOffset UploadedAt, DateTimeOffset? RecordedAt, string Title, IReadOnlyList<string> Attendees,
    IReadOnlyList<string> Tags, string Locales, RecordingState State, string? FailureReason,
    double? FailureDetail = null, bool DetailsConfirmed = true, Guid? TypeId = null, DateTimeOffset? ProcessedAt = null);

/// <summary>One uploaded file of a recording. <paramref name="Number"/> names the artifact (<see cref="ArtifactNames.Part"/>), <paramref name="Order"/> is the join order, <paramref name="Uploaded"/> is false until the file is stored.</summary>
public sealed record RecordingPart(int Order, string FileName, string ContentType, long SizeBytes, int Number = 1, bool Uploaded = true);

public enum PartOutcome { Ok, NotFound, WrongState, Duplicate, Mismatch }

public sealed record Suggestion(string Value, int Count, DateTimeOffset LastUsedAt);

public sealed record Suggestions(IReadOnlyList<Suggestion> Tags, IReadOnlyList<Suggestion> Attendees)
{
    /// <summary>The fake-repository version: counts recordings that have the value. Postgres gets the same rows from SQL and calls <see cref="Build"/>.</summary>
    public static Suggestions Of(IEnumerable<Recording> recordings)
    {
        var all = recordings.ToList();
        static IEnumerable<Suggestion> Rows(IEnumerable<Recording> rs, Func<Recording, IEnumerable<string>> values) =>
            rs.SelectMany(r => values(r).Distinct().Select(v => (v, r.UploadedAt))).GroupBy(x => x.v)
              .Select(g => new Suggestion(g.Key, g.Count(), g.Max(x => x.UploadedAt)));
        return Build(Rows(all, r => r.Tags), Rows(all, r => r.Attendees));
    }

    /// <summary>Tags stay case-exact. Attendees that differ only in case merge and keep the most used spelling. Sorted by count descending, then value.</summary>
    public static Suggestions Build(IEnumerable<Suggestion> tags, IEnumerable<Suggestion> attendees) =>
        new(Sort(tags), Sort(attendees.GroupBy(a => a.Value, StringComparer.OrdinalIgnoreCase).Select(g =>
            new Suggestion(g.OrderByDescending(a => a.Count).ThenBy(a => a.Value, StringComparer.Ordinal).First().Value, g.Sum(a => a.Count), g.Max(a => a.LastUsedAt)))));

    private static IReadOnlyList<Suggestion> Sort(IEnumerable<Suggestion> rows) =>
        [.. rows.OrderByDescending(s => s.Count).ThenBy(s => s.Value, StringComparer.Ordinal)];
}

public enum LabelKind { Attendee, Tag }

public static class Labels
{
    /// <summary>The list with <paramref name="from"/> replaced by <paramref name="to"/> (null removes it), or null when nothing changes. Attendees match case-insensitively, tags exactly. A merge keeps one entry.</summary>
    public static IReadOnlyList<string>? Replace(IReadOnlyList<string> list, LabelKind kind, string from, string? to)
    {
        var cmp = kind == LabelKind.Attendee ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        var result = list.Select(v => cmp.Equals(v, from) ? to : v).OfType<string>().Distinct(cmp).ToList();
        return result.SequenceEqual(list) ? null : result;
    }
}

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
    /// Conditional update plus enqueue in one transaction. Allowed from Failed, or from Uploaded, Queued, AwaitingDetails, AwaitingType, Converting, Transcribing, Correcting, Writing, AwaitingAnswers, AwaitingSpeakers, Finalizing or Done
    /// when no live job exists. BlockedAuth counts as Failed. BlockedQuota clears the not-before time of its waiting job. False when not allowed; concurrent calls give one true.
    /// </summary>
    Task<bool> TryMarkQueuedForRetry(TenantId tenant, Guid id, CancellationToken ct);

    /// <summary>Sets DetailsConfirmed. Queues the job when the state is AwaitingDetails. Null when not found.</summary>
    Task<bool?> ConfirmDetails(TenantId tenant, Guid id, CancellationToken ct);

    /// <summary>Confirms and queues AwaitingDetails recordings uploaded before <paramref name="before"/>. Returns the count.</summary>
    Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct);

    /// <summary>Queues BlockedAuth recordings and Done recordings with no Correct step record while the Correct step is on, in one transaction. Returns the count.</summary>
    Task<int> RequeueForCorrection(TenantId tenant, CancellationToken ct);

    /// <summary>The tenant's distinct tags and attendees with a count and the newest UploadedAt of a recording that has the value.</summary>
    Task<Suggestions> Suggestions(TenantId tenant, CancellationToken ct);

    /// <summary>Replaces an attendee or tag in every recording of the tenant, in one transaction. Returns the number of recordings changed. Touches no step record.</summary>
    Task<int> RenameLabel(TenantId tenant, LabelKind kind, string from, string to, CancellationToken ct);

    /// <summary>Removes an attendee or tag from every recording of the tenant, in one transaction. Returns the number of recordings changed.</summary>
    Task<int> DeleteLabel(TenantId tenant, LabelKind kind, string value, CancellationToken ct);

    /// <summary>Registers an unfinished part. Allowed only in Uploaded and AwaitingDetails. The first part also registers the original upload as part 1. Duplicate when the number exists.</summary>
    Task<PartOutcome> AddPart(TenantId tenant, Guid id, int number, string fileName, string contentType, long sizeBytes, CancellationToken ct);

    /// <summary>Marks a registered part as stored.</summary>
    Task CompletePart(TenantId tenant, Guid id, int number, CancellationToken ct);

    /// <summary>Sets the join order. <paramref name="numbers"/> must list every stored part once, else Mismatch. An unfinished part that the list leaves out is dropped: the client removed its file. A list of only 1 is accepted without parts. Allowed only in Uploaded and AwaitingDetails.</summary>
    Task<PartOutcome> SetPartOrder(TenantId tenant, Guid id, IReadOnlyList<int> numbers, CancellationToken ct);

    /// <summary>The parts in join order. Empty for a single-file recording.</summary>
    Task<IReadOnlyList<RecordingPart>> Parts(TenantId tenant, Guid id, CancellationToken ct);

    /// <summary>Deletes the recording, its job and its step rows. False when not found for this tenant.</summary>
    Task<bool> Delete(TenantId tenant, Guid id, CancellationToken ct);
}

/// <summary>Reads one output type of a tenant. Null when it does not exist (any more).</summary>
public interface IOutputTypeReader
{
    Task<OutputType?> Get(TenantId tenant, Guid id, CancellationToken ct);
}

public sealed record ArtifactFile(string Name, long Size);

public interface IArtifactStore
{
    Task Write(TenantId tenant, Guid recordingId, string name, Stream content, CancellationToken ct);
    Task<Stream?> OpenRead(TenantId tenant, Guid recordingId, string name, CancellationToken ct);
    string LocalPath(TenantId tenant, Guid recordingId, string name); // for ffmpeg

    /// <summary>A unique temp file in the artifact folder: <c>&lt;dir&gt;/&lt;name&gt;.&lt;guid&gt;.tmp</c>. Same volume as the artifact, so a rename is atomic.</summary>
    string TempPath(TenantId tenant, Guid recordingId, string name);

    /// <summary>Deletes every artifact of the recording. No error when the folder does not exist.</summary>
    Task DeleteAll(TenantId tenant, Guid recordingId, CancellationToken ct);

    Task<IReadOnlyList<ArtifactFile>> List(TenantId tenant, Guid recordingId, CancellationToken ct);

    /// <summary>Deletes the artifacts of the recording whose name starts with the prefix. No error when there are none.</summary>
    Task DeletePrefix(TenantId tenant, Guid recordingId, string prefix, CancellationToken ct);
}

/// <summary>All artifacts of one user.</summary>
public interface ITenantFiles
{
    /// <summary>Deletes the folder of the tenant, also files that no row names. No error when it does not exist.</summary>
    Task DeleteTenant(TenantId tenant, CancellationToken ct);
}

public interface IRecordingEvents
{
    Task UploadCompleted(Recording recording, CancellationToken ct);
}

public sealed class NoopRecordingEvents : IRecordingEvents
{
    public Task UploadCompleted(Recording recording, CancellationToken ct) => Task.CompletedTask;
}
