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
