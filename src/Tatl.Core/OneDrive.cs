namespace Tatl.Core;

public sealed record OneDriveConnection(TenantId Tenant, string Account, DateTimeOffset SavedAt, string? Trouble, string Folder = "", string? FolderId = null);

public sealed record InboxEntry(
    Guid RecordingId, string ItemId, string ETag, string Name, DateTimeOffset SavedAt, string ContentSha256, InboxWrite? Unconfirmed = null)
{
    /// <summary>False when Microsoft did not yet tell that it has a note of this recording.</summary>
    public bool Confirmed => ItemId.Length > 0;
}

/// <summary>
/// A write that was sent and that Microsoft did not confirm. <see cref="Folder"/> is the address of the folder of a new
/// note, and null for a write over the note of the entry. <see cref="Outcome"/> is what the person hears when it did arrive.
/// </summary>
public sealed record InboxWrite(string? Folder, string Name, string ContentSha256, SaveOutcome Outcome);

public interface IOneDriveConnectionStore
{
    Task Save(TenantId tenant, string account, string refreshToken, CancellationToken ct);

    Task<OneDriveConnection?> Get(TenantId tenant, CancellationToken ct);

    Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct);

    Task<bool> ReplaceToken(OneDriveConnection connection, string refreshToken, CancellationToken ct);

    Task<bool> MarkTrouble(OneDriveConnection connection, string reason, CancellationToken ct);

    Task<bool> SetFolder(OneDriveConnection connection, string folder, string? folderId, CancellationToken ct);

    /// <summary>Changes nothing when the person set another folder in the meantime.</summary>
    Task<bool> SetFolderId(OneDriveConnection connection, string folderId, CancellationToken ct);

    Task Delete(TenantId tenant, CancellationToken ct);
}

public interface IInboxEntries
{
    Task<InboxEntry?> Get(TenantId tenant, Guid recordingId, CancellationToken ct);

    Task<bool> Put(TenantId tenant, InboxEntry entry, CancellationToken ct);

    Task Remove(TenantId tenant, Guid recordingId, CancellationToken ct);
}

public sealed record DeviceCode(string Code, string UserCode, Uri Address, DateTimeOffset ExpiresAt, TimeSpan Pause);

public enum SignInState { Waiting, SlowDown, Refused, TooLate, Done }

/// <summary><see cref="Account"/> and <see cref="RefreshToken"/> are set only for <see cref="SignInState.Done"/>. The account is empty when Microsoft does not tell a name.</summary>
public sealed record SignInResult(SignInState State, string? Account = null, string? RefreshToken = null)
{
    public override string ToString() => State.ToString();
}

public enum SaveOutcome { Created, Replaced, ChangedInInbox, GoneFromInbox }

public sealed record SaveResult(SaveOutcome Outcome, string ItemId, string ETag, string Name, DateTimeOffset SavedAt, string ContentSha256)
{
    public InboxEntry Entry(Guid recordingId) => new(recordingId, ItemId, ETag, Name, SavedAt, ContentSha256);
}

public enum OneDriveFailure { SignedOut, Refused, Full, Busy, OutOfReach, NotAFolder }

/// <summary><see cref="Path"/> is the place from the top of the OneDrive, as Microsoft names it now. Null when Microsoft does not tell it. <see cref="ItemId"/> is null for the folder of Tatl itself.</summary>
public sealed record FolderPlace(string? Path, string? ItemId = null);

/// <summary>The folder of the inbox: a path inside the folder of Tatl. Empty is the folder of Tatl itself.</summary>
public static class InboxFolder
{
    public const int MaxLevels = 4;
    public const int MaxLength = 200;
    private const string Refused = "\"*:<>?\\|";

    private static readonly HashSet<string> Reserved = new(
        [".lock", "CON", "PRN", "AUX", "NUL", "desktop.ini", .. Enumerable.Range(0, 10).SelectMany(n => new[] { $"COM{n}", $"LPT{n}" })],
        StringComparer.OrdinalIgnoreCase);

    public static bool TryParse(string? value, out string folder, out string? reason)
    {
        folder = "";
        var path = (value ?? "").Trim().Trim('/').Trim();
        string[] parts = path.Length == 0 ? [] : [.. path.Split('/').Select(p => p.Trim())];
        reason = parts.Select(Refusal).FirstOrDefault(r => r is not null);
        if (reason is null && parts.Length > MaxLevels) reason = "too-deep";
        var joined = string.Join('/', parts);
        if (reason is null && joined.Length > MaxLength) reason = "too-long";
        if (reason is not null) return false;

        folder = joined;
        return true;
    }

    private static string? Refusal(string part)
    {
        if (part.Length == 0) return "empty-name";
        if (part is "." or "..") return "dots";
        if (part.Any(c => char.IsControl(c) || Refused.Contains(c)) || LoneSurrogate(part)) return "character";
        if (part.EndsWith('.')) return "trailing-dot";
        if (Reserved.Contains(part) || part.StartsWith("~$", StringComparison.Ordinal) || part.Contains("_vti_", StringComparison.OrdinalIgnoreCase))
            return "reserved";
        return null;
    }

    private static bool LoneSurrogate(string part) =>
        part.EnumerateRunes().Count(r => r.Value == 0xFFFD) != part.Count(c => c == '\uFFFD');
}

public sealed class OneDriveException(OneDriveFailure failure, TimeSpan? retryAfter = null)
    : Exception($"OneDrive: {failure}.")
{
    public OneDriveFailure Failure { get; } = failure;

    public TimeSpan? RetryAfter { get; } = retryAfter;
}

/// <summary>The calls throw <see cref="OneDriveException"/> with the reason for the page.</summary>
public interface IOneDrive
{
    Task<DeviceCode> StartSignIn(CancellationToken ct);

    Task<SignInResult> PollSignIn(string deviceCode, CancellationToken ct);

    /// <summary>
    /// <paramref name="keep"/> stores an entry. It runs before each write, and when a note of a lost write is found.
    /// Nothing is written when it throws.
    /// </summary>
    Task<SaveResult> Save(
        TenantId tenant, Guid recordingId, string name, byte[] content, InboxEntry? earlier, Func<InboxEntry, Task> keep, CancellationToken ct);

    /// <summary>Makes the folder when it is not there. <paramref name="folder"/> comes from <see cref="InboxFolder.TryParse"/>.</summary>
    Task<FolderPlace> EnsureFolder(TenantId tenant, string folder, CancellationToken ct);

    /// <summary>The folder that the person set, also after a move. Changes nothing. Null when the folder is not there.</summary>
    Task<FolderPlace?> FindFolder(TenantId tenant, CancellationToken ct);
}
