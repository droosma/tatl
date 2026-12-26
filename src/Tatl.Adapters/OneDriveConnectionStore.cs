using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Adapters;

public sealed class OneDriveConnectionRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string ProtectedToken { get; set; } = "";
    public string Account { get; set; } = "";
    public DateTimeOffset SavedAt { get; set; }
    public string? Trouble { get; set; }
    public string Folder { get; set; } = "";
    public string? FolderId { get; set; }
}

public sealed class InboxNoteRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public Guid RecordingId { get; set; }
    public string ItemId { get; set; } = "";
    public string ETag { get; set; } = "";
    public string Name { get; set; } = "";
    public DateTimeOffset SavedAt { get; set; }
    public string ContentSha256 { get; set; } = "";
    public string? SentFolder { get; set; }
    public string? SentName { get; set; }
    public string? SentSha256 { get; set; }
    public string? SentOutcome { get; set; }
}

public sealed class OneDriveConnectionStore(TatlDbContext db, IDataProtectionProvider provider, ILogger<OneDriveConnectionStore> logger) : IOneDriveConnectionStore
{
    public const string Purpose = "Tatl.OneDriveToken.v1";

    public Task Save(TenantId tenant, string account, string refreshToken, CancellationToken ct)
    {
        var protectedToken = Protect(tenant, refreshToken);
        var savedAt = DateTimeOffset.UtcNow;
        return db.Database.ExecuteSqlAsync($"""
            INSERT INTO onedrive_connections (provider, user_id, protected_token, account, saved_at, trouble, folder)
            VALUES ({tenant.Provider}, {tenant.UserId}, {protectedToken}, {account}, {savedAt}, NULL, '')
            ON CONFLICT (provider, user_id) DO UPDATE
            SET protected_token = excluded.protected_token, account = excluded.account, saved_at = excluded.saved_at, trouble = NULL
            """, ct);
    }

    public async Task<OneDriveConnection?> Get(TenantId tenant, CancellationToken ct) =>
        await Rows(tenant).AsNoTracking().FirstOrDefaultAsync(ct) is { } r
            ? new OneDriveConnection(tenant, r.Account, r.SavedAt, r.Trouble, r.Folder, r.FolderId)
            : null;

    public async Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct)
    {
        if (await Rows(tenant).AsNoTracking().Select(r => r.ProtectedToken).FirstOrDefaultAsync(ct) is not { } p)
        {
            return null;
        }

        return TenantProtector.TryUnprotect(provider, Purpose, tenant, p, logger, "OneDrive token");
    }

    public async Task<bool> ReplaceToken(OneDriveConnection connection, string refreshToken, CancellationToken ct)
    {
        var protectedToken = Protect(connection.Tenant, refreshToken);
        return await SameSignIn(connection).ExecuteUpdateAsync(u => u
            .SetProperty(r => r.ProtectedToken, protectedToken)
            .SetProperty(r => r.Trouble, (string?)null), ct) > 0;
    }

    public async Task<bool> MarkTrouble(OneDriveConnection connection, string reason, CancellationToken ct) =>
        await SameSignIn(connection).ExecuteUpdateAsync(u => u.SetProperty(r => r.Trouble, reason), ct) > 0;

    public async Task<bool> SetFolder(OneDriveConnection connection, string folder, string? folderId, CancellationToken ct) =>
        await SameSignIn(connection).ExecuteUpdateAsync(u => u
            .SetProperty(r => r.Folder, folder)
            .SetProperty(r => r.FolderId, folderId), ct) > 0;

    public async Task<bool> SetFolderId(OneDriveConnection connection, string folderId, CancellationToken ct) =>
        await SameSignIn(connection).Where(r => r.Folder == connection.Folder)
            .ExecuteUpdateAsync(u => u.SetProperty(r => r.FolderId, folderId), ct) > 0;

    public Task Delete(TenantId tenant, CancellationToken ct) => Rows(tenant).ExecuteDeleteAsync(ct);

    private string Protect(TenantId tenant, string refreshToken) =>
        TenantProtector.For(provider, Purpose, tenant).Protect(refreshToken);

    private IQueryable<OneDriveConnectionRow> Rows(TenantId tenant) =>
        db.OneDriveConnections.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId);

    private IQueryable<OneDriveConnectionRow> SameSignIn(OneDriveConnection connection) =>
        Rows(connection.Tenant).Where(r => r.SavedAt == connection.SavedAt);
}

public sealed class InboxEntries(TatlDbContext db) : IInboxEntries
{
    public async Task<InboxEntry?> Get(TenantId tenant, Guid recordingId, CancellationToken ct) =>
        await Rows(tenant, recordingId).AsNoTracking().FirstOrDefaultAsync(ct) is { } r
            ? new InboxEntry(r.RecordingId, r.ItemId, r.ETag, r.Name, r.SavedAt, r.ContentSha256, Unconfirmed(r))
            : null;

    public async Task<bool> Put(TenantId tenant, InboxEntry entry, CancellationToken ct)
    {
        var savedAt = entry.SavedAt.ToUniversalTime();
        var sent = entry.Unconfirmed;
        var outcome = sent?.Outcome.ToString();
        return await db.Database.ExecuteSqlAsync($"""
            INSERT INTO inbox_notes (provider, user_id, recording_id, item_id, e_tag, name, saved_at, content_sha256, sent_folder, sent_name, sent_sha256, sent_outcome)
            SELECT provider, user_id, id, {entry.ItemId}, {entry.ETag}, {entry.Name}, {savedAt}, {entry.ContentSha256}, {sent?.Folder}, {sent?.Name}, {sent?.ContentSha256}, {outcome}
            FROM recordings WHERE id = {entry.RecordingId} AND provider = {tenant.Provider} AND user_id = {tenant.UserId}
            FOR KEY SHARE
            ON CONFLICT (provider, user_id, recording_id) DO UPDATE
            SET item_id = excluded.item_id, e_tag = excluded.e_tag, name = excluded.name, saved_at = excluded.saved_at, content_sha256 = excluded.content_sha256,
                sent_folder = excluded.sent_folder, sent_name = excluded.sent_name, sent_sha256 = excluded.sent_sha256, sent_outcome = excluded.sent_outcome
            """, ct) > 0;
    }

    public Task Remove(TenantId tenant, Guid recordingId, CancellationToken ct) => Rows(tenant, recordingId).ExecuteDeleteAsync(ct);

    private static InboxWrite? Unconfirmed(InboxNoteRow r) =>
        r is { SentName: { } name, SentSha256: { } hash, SentOutcome: { } outcome }
            ? new InboxWrite(r.SentFolder, name, hash, Enum.Parse<SaveOutcome>(outcome))
            : null;

    private IQueryable<InboxNoteRow> Rows(TenantId tenant, Guid recordingId) =>
        db.InboxNotes.Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId && r.RecordingId == recordingId);
}
