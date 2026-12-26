namespace Tatl.Core;

public sealed record OneDriveConnection(TenantId Tenant, string Account, DateTimeOffset SavedAt, string? Trouble);

public sealed record InboxEntry(Guid RecordingId, string ItemId, string ETag, string Name, DateTimeOffset SavedAt, string ContentSha256);

public interface IOneDriveConnectionStore
{
    Task Save(TenantId tenant, string account, string refreshToken, CancellationToken ct);

    Task<OneDriveConnection?> Get(TenantId tenant, CancellationToken ct);

    Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct);

    Task<bool> ReplaceToken(OneDriveConnection connection, string refreshToken, CancellationToken ct);

    Task<bool> MarkTrouble(OneDriveConnection connection, string reason, CancellationToken ct);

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

public enum OneDriveFailure { SignedOut, Refused, Full, Busy, OutOfReach }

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

    Task<SaveResult> Save(TenantId tenant, string name, byte[] content, InboxEntry? earlier, CancellationToken ct);
}
