using Tatl.Core;
using tusdotnet.Stores;

namespace Tatl.Host;

/// <summary>
/// Deletes all data of one user, and the user row last. When a step fails the row stays, so the clear can run again:
/// every step is fine with data that is already gone. The caller checks that the user is blocked.
/// </summary>
public sealed class UserDataCleaner(TusDiskStore uploads, UploadSweeper sweeper, IRecordingRepository recordings, IArtifactStore artifacts,
    ITenantFiles files, IUserDataStore data, IUserStore users, IImportStopper imports, IUploadFiles uploadFiles)
{
    public async Task Clear(TenantId tenant, CancellationToken ct)
    {
        await imports.Stop(tenant, ct);
        // Uploads first: the sweeper would turn a complete one into a new recording.
        await TatlUploads.DeleteUploads(tenant, uploadFiles, uploads, sweeper.Directory, ct);

        // The same delete as for one recording (rows first, then the folder), so a running job ends as it does there.
        foreach (var recording in await recordings.List(tenant, ct))
        {
            await recordings.Delete(tenant, recording.Id, ct);
            await artifacts.DeleteAll(tenant, recording.Id, ct);
        }

        await data.DeleteRows(tenant, ct);
        // Also a folder whose rows an earlier run deleted before it stopped.
        await files.DeleteTenant(tenant, ct);
        await users.Remove(tenant.Provider, tenant.UserId, ct);
    }
}
