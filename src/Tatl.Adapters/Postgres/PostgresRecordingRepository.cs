using Microsoft.EntityFrameworkCore;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

/// <summary>The row of the recordings table. The tenant is two columns: provider and user_id.</summary>
public sealed class RecordingRow
{
    public Guid Id { get; set; }
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string FileName { get; set; } = "";
    public string ContentType { get; set; } = "";
    public long SizeBytes { get; set; }
    public DateTimeOffset UploadedAt { get; set; }
    public DateTimeOffset? RecordedAt { get; set; }
    public string Title { get; set; } = "";
    public List<string> Attendees { get; set; } = [];
    public List<string> Tags { get; set; } = [];
    public string Locales { get; set; } = "";
    public string State { get; set; } = "";
    public string? FailureReason { get; set; }

    public static RecordingRow From(Recording r) => new()
    {
        Id = r.Id, Provider = r.Tenant.Provider, UserId = r.Tenant.UserId, FileName = r.FileName, ContentType = r.ContentType,
        SizeBytes = r.SizeBytes, UploadedAt = r.UploadedAt.ToUniversalTime(), RecordedAt = r.RecordedAt?.ToUniversalTime(), Title = r.Title,
        Attendees = [.. r.Attendees], Tags = [.. r.Tags], Locales = r.Locales, State = r.State.ToString(), FailureReason = r.FailureReason,
    };

    public Recording ToRecording() => new(Id, new TenantId(Provider, UserId), FileName, ContentType, SizeBytes, UploadedAt,
        RecordedAt, Title, Attendees, Tags, Locales, Enum.Parse<RecordingState>(State), FailureReason);
}

public sealed class PostgresRecordingRepository(TatlDbContext db) : IRecordingRepository
{
    public async Task Add(Recording recording, CancellationToken ct)
    {
        db.Recordings.Add(RecordingRow.From(recording));
        await db.SaveChangesAsync(ct);
    }

    public async Task<Recording?> Get(TenantId tenant, Guid id, CancellationToken ct) =>
        (await db.Recordings.AsNoTracking()
            .FirstOrDefaultAsync(r => r.Id == id && r.Provider == tenant.Provider && r.UserId == tenant.UserId, ct))?.ToRecording();

    public async Task<IReadOnlyList<Recording>> List(TenantId tenant, CancellationToken ct) =>
        (await db.Recordings.AsNoTracking().Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId)
            .OrderByDescending(r => r.UploadedAt).ToListAsync(ct)).Select(r => r.ToRecording()).ToList();

    public async Task Update(Recording recording, CancellationToken ct)
    {
        var row = await db.Recordings.FirstOrDefaultAsync(
            r => r.Id == recording.Id && r.Provider == recording.Tenant.Provider && r.UserId == recording.Tenant.UserId, ct)
            ?? throw new KeyNotFoundException($"Recording {recording.Id} not found for this tenant.");
        db.Entry(row).CurrentValues.SetValues(RecordingRow.From(recording));
        row.Attendees = [.. recording.Attendees];
        row.Tags = [.. recording.Tags];
        await db.SaveChangesAsync(ct);
    }
}
