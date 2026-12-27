using tusdotnet.Stores;

namespace Tatl.Host;

public sealed record UploadProgress(long? Length, long Offset, DateTimeOffset? Expires);

/// <summary>The reads of a folder of uploads that another task can clear at the same time.</summary>
public interface IUploadFiles
{
    string[] List(string directory, string pattern);
    Task<UploadProgress> Progress(TusDiskStore store, string fileId, CancellationToken ct);
}

internal sealed class DiskUploadFiles : IUploadFiles
{
    public string[] List(string directory, string pattern) => Directory.GetFiles(directory, pattern);

    public async Task<UploadProgress> Progress(TusDiskStore store, string fileId, CancellationToken ct) =>
        new(await store.GetUploadLengthAsync(fileId, ct), await store.GetUploadOffsetAsync(fileId, ct), await store.GetExpirationAsync(fileId, ct));
}

/// <summary>A file that is gone already is not an error: a stop, a clear, a sweep and the client remove the same uploads. Each other error stays.</summary>
internal static class UploadFileRules
{
    public static async Task<string?> ReadIfThere(string path, CancellationToken ct)
    {
        try { return await File.ReadAllTextAsync(path, ct); }
        catch (FileNotFoundException) { return null; }
    }

    public static async Task<UploadProgress?> ProgressIfThere(this IUploadFiles files, TusDiskStore store, string fileId, CancellationToken ct)
    {
        if (!await store.FileExistAsync(fileId, ct)) return null;
        try { return await files.Progress(store, fileId, ct); }
        catch (FileNotFoundException) { return null; }
    }
}
