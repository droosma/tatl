using System.Text.Json;

namespace Tatl.Core;

/// <summary>One candidate for a join: the recording, the size of its converted WAV, and whether it is already a joined recording or a part of one (joins are one level only).</summary>
public sealed record JoinCandidate(Recording Recording, long WavBytes, bool IsJoinedOrPart);

/// <summary>Why a join is refused. <see cref="JoinPlan.Check"/> returns the first one in the order TooFew, OtherTenant, NotConverted, Nested, TooLong.</summary>
public enum JoinRefusal { TooFew, NotConverted, Nested, TooLong, OtherTenant }

/// <summary>The details of the joined recording, built from its parts (owner decision 3, #421 interview 2026-12-20).</summary>
public sealed record JoinDetails(string Title, DateTimeOffset? RecordedAt, IReadOnlyList<string> Attendees,
    IReadOnlyList<string> Tags, string Locales, Guid? TypeId, IReadOnlyList<Guid> Order);

/// <summary>The one tested rule for who may be joined and what the joined recording looks like. Pure: no I/O.</summary>
public static class JoinPlan
{
    /// <summary>The total audio of a joined recording is at most 5 hours.</summary>
    public static readonly TimeSpan MaxDuration = TimeSpan.FromHours(5);

    /// <summary>The joined WAV is at most 500 MB. This is the tighter Fast limit: 5 h of 16 kHz mono WAV is about 576 MB, so it binds at about 4.55 h.</summary>
    public const long MaxBytes = 500L * 1024 * 1024;

    private const int WavHeaderBytes = 44;
    private const int WavBytesPerMs = 32; // 16 kHz mono 16-bit: 32000 bytes per second

    /// <summary>16 kHz mono 16-bit WAV: 44-byte header, 32 bytes per ms.</summary>
    public static long DurationMs(long wavBytes) => Math.Max(0, wavBytes - WavHeaderBytes) / WavBytesPerMs;

    private static bool IsConverted(JoinCandidate part) =>
        part.WavBytes > WavHeaderBytes && // a header-only or truncated WAV has no audio
        part.Recording.State is not (RecordingState.Uploaded or RecordingState.Queued or RecordingState.Converting);

    /// <summary>True when a joined WAV of this size is over <see cref="MaxBytes"/> or <see cref="MaxDuration"/>. The join check and Convert both use it.</summary>
    public static bool Exceeds(long wavBytes) => wavBytes > MaxBytes || DurationMs(wavBytes) > (long)MaxDuration.TotalMilliseconds;

    /// <summary>The first refusal in the order TooFew, OtherTenant, NotConverted, Nested, TooLong. Null when the parts may be joined. TooFew covers fewer than two parts and every list that holds the same recording more than once.</summary>
    public static JoinRefusal? Check(TenantId tenant, IReadOnlyList<JoinCandidate> parts)
    {
        if (parts.Count < 2 || parts.Select(p => p.Recording.Id).Distinct().Count() != parts.Count) return JoinRefusal.TooFew;
        if (parts.Any(p => p.Recording.Tenant != tenant)) return JoinRefusal.OtherTenant;
        if (parts.Any(p => !IsConverted(p))) return JoinRefusal.NotConverted;
        if (parts.Any(p => p.IsJoinedOrPart)) return JoinRefusal.Nested;
        long dataBytes = parts.Sum(p => Math.Max(0, p.WavBytes - WavHeaderBytes));
        if (Exceeds(WavHeaderBytes + dataBytes)) return JoinRefusal.TooLong; // the joined WAV has one header
        return null;
    }

    /// <summary>
    /// Builds the joined recording's details. Parts are ordered by <c>RecordedAt ?? UploadedAt</c>, then by <c>UploadedAt</c>.
    /// Attendees and tags are a union over the parts (owner decision 3): case-insensitive, first spelling kept, order of first appearance.
    /// <see cref="JoinDetails.RecordedAt"/> is the earliest part's date. Title and locales come from the first part.
    /// The type id is kept only when every part has the same one.
    /// </summary>
    public static JoinDetails Build(IReadOnlyList<JoinCandidate> parts)
    {
        var ordered = parts
            .OrderBy(p => p.Recording.RecordedAt ?? p.Recording.UploadedAt)
            .ThenBy(p => p.Recording.UploadedAt)
            .ToList();
        var first = ordered[0].Recording;
        return new JoinDetails(
            first.Title,
            ordered.Select(p => p.Recording.RecordedAt ?? p.Recording.UploadedAt).Min(),
            Union(ordered, p => p.Recording.Attendees, StringComparer.OrdinalIgnoreCase),
            Union(ordered, p => p.Recording.Tags, StringComparer.OrdinalIgnoreCase),
            first.Locales,
            ordered.Select(p => p.Recording.TypeId).Distinct().Count() == 1 ? first.TypeId : null,
            [.. ordered.Select(p => p.Recording.Id)]);
    }

    private static IReadOnlyList<string> Union(IReadOnlyList<JoinCandidate> ordered,
        Func<JoinCandidate, IReadOnlyList<string>> values, StringComparer comparer)
    {
        var seen = new HashSet<string>(comparer);
        var result = new List<string>();
        foreach (var part in ordered)
            foreach (var value in values(part))
                if (seen.Add(value)) result.Add(value);
        return result;
    }
}

/// <summary>One part of a joined recording in the <c>join.json</c> artifact: where it sits in the joined audio.</summary>
public sealed record JoinPart(Guid RecordingId, int Number, long OffsetMs, long DurationMs);

/// <summary>The <c>join.json</c> artifact: the ordered parts of a joined recording, used to propose speaker names by time overlap (#494).</summary>
public static class JoinManifest
{
    public const string Name = "join.json";

    /// <summary>The file shape of DESIGN.md's artifact table: an object with one <c>parts</c> property.</summary>
    private sealed record Document(IReadOnlyList<JoinPart> Parts);

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static byte[] Serialize(IReadOnlyList<JoinPart> parts) =>
        JsonSerializer.SerializeToUtf8Bytes(new Document(parts), Json);

    public static IReadOnlyList<JoinPart> Parse(ReadOnlySpan<byte> json) =>
        JsonSerializer.Deserialize<Document>(json, Json)?.Parts is { } parts && parts.All(p => p is not null)
            ? parts
            : throw new JsonException($"'{Name}' has no parts or an empty part.");
}

/// <summary>The join relation between a joined recording and its parts (table <c>recording_joins</c>). Deleting a recording removes its rows, so deleting the joined recording un-joins the parts. Every method takes the tenant; a recording of another tenant is never read or changed.</summary>
public interface IRecordingJoins
{
    /// <summary>Stores the parts in the given order, all or nothing. Throws <see cref="InvalidOperationException"/> when a part is already in a join, or a recording is not one of the tenant.</summary>
    Task Add(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct);

    /// <summary>The part ids of a joined recording, in position order.</summary>
    Task<IReadOnlyList<Guid>> PartsOf(TenantId tenant, Guid joinedId, CancellationToken ct);

    /// <summary>The joined recording a part belongs to. Null when the part is not part of a join.</summary>
    Task<Guid?> JoinedOf(TenantId tenant, Guid partId, CancellationToken ct);

    /// <summary>Joined id to part count, for every joined recording of the tenant.</summary>
    Task<IReadOnlyDictionary<Guid, int>> JoinedCounts(TenantId tenant, CancellationToken ct);

    /// <summary>Every part id of the tenant that is part of a join.</summary>
    Task<IReadOnlySet<Guid>> AllParts(TenantId tenant, CancellationToken ct);
}