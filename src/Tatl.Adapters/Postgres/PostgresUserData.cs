using Microsoft.EntityFrameworkCore;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

/// <summary>
/// Every table with a tenant (<c>provider</c>, <c>user_id</c>) is in <see cref="Covered"/>, apart from users.
/// A test fails for a table that is missing. recording_joins has no tenant: it goes with its recordings.
/// </summary>
public sealed class PostgresUserData(TatlDbContext db) : IUserDataStore
{
    private sealed record Table(Type Row, Func<TatlDbContext, TenantId, CancellationToken, Task> Delete);

    private static readonly Table[] Tables =
    [
        Of<RecordingRow>(), Of<RecordingPartRow>(), Of<StepRecordRow>(), Of<PipelineJobRow>(), Of<SideRequestRow>(),
        Of<SpeechConnectionRow>(), Of<ClaudeConnectionRow>(), Of<ConnectionTestRow>(), Of<OutputTypeRow>(), Of<StepSettingRow>(),
        Of<OneDriveConnectionRow>(), Of<InboxNoteRow>(),
    ];

    public static IReadOnlyList<Type> Covered { get; } = [.. Tables.Select(t => t.Row)];

    public async Task DeleteRows(TenantId tenant, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        foreach (var table in Tables)
        {
            await table.Delete(db, tenant, ct);
        }

        await transaction.CommitAsync(ct);
    }

    private static Table Of<TRow>() where TRow : class => new(typeof(TRow), (db, tenant, ct) => db.Set<TRow>()
        .Where(r => EF.Property<string>(r, "Provider") == tenant.Provider && EF.Property<string>(r, "UserId") == tenant.UserId)
        .ExecuteDeleteAsync(ct));
}
