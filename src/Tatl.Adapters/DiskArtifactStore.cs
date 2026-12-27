using Tatl.Core;

namespace Tatl.Adapters;

/// <summary>Layout: {root}/{provider}/{userId}/{recordingId}/{name}. A write goes to a temp file, then an atomic rename.</summary>
public sealed class DiskArtifactStore(string dataRoot) : IArtifactStore, ITenantFiles
{
    private static readonly Lock Removal = new();

    public async Task Write(TenantId tenant, Guid recordingId, string name, Stream content, CancellationToken ct)
    {
        var path = LocalPath(tenant, recordingId, name);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temp = TempPath(tenant, recordingId, name);
        try
        {
            await using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                await content.CopyToAsync(file, ct);
            }

            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    public Task<Stream?> OpenRead(TenantId tenant, Guid recordingId, string name, CancellationToken ct)
    {
        var path = LocalPath(tenant, recordingId, name);
        return Task.FromResult<Stream?>(File.Exists(path) ? new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, useAsync: true) : null);
    }

    public string LocalPath(TenantId tenant, Guid recordingId, string name) =>
        Path.Combine(Root(dataRoot), Segment(tenant.Provider), Segment(tenant.UserId), recordingId.ToString("N"), Segment(name));

    public string TempPath(TenantId tenant, Guid recordingId, string name) =>
        LocalPath(tenant, recordingId, name) + "." + Guid.NewGuid().ToString("N") + ".tmp";

    public Task DeleteAll(TenantId tenant, Guid recordingId, CancellationToken ct)
    {
        var dir = Path.GetDirectoryName(LocalPath(tenant, recordingId, "x"))!;
        Remove(dir);
        return Task.CompletedTask;
    }

    public Task<IReadOnlyList<ArtifactFile>> List(TenantId tenant, Guid recordingId, CancellationToken ct)
    {
        var folder = new DirectoryInfo(Path.GetDirectoryName(LocalPath(tenant, recordingId, "x"))!);
        var files = new List<ArtifactFile>();
        try
        {
            foreach (var file in folder.EnumerateFiles())
            {
                ct.ThrowIfCancellationRequested();
                try
                {
                    if (file.LinkTarget is null) files.Add(new ArtifactFile(file.Name, file.Length));
                }
                catch (FileNotFoundException)
                {
                }
            }
        }
        catch (DirectoryNotFoundException)
        {
            files.Clear();
        }

        return Task.FromResult<IReadOnlyList<ArtifactFile>>([.. files.OrderBy(f => f.Name, StringComparer.Ordinal)]);
    }

    public Task DeleteTenant(TenantId tenant, CancellationToken ct)
    {
        var dir = Path.Combine(Root(dataRoot), Segment(tenant.Provider), Segment(tenant.UserId));
        Remove(dir);
        return Task.CompletedTask;
    }

    public Task DeletePrefix(TenantId tenant, Guid recordingId, string prefix, CancellationToken ct)
    {
        var dir = Path.GetDirectoryName(LocalPath(tenant, recordingId, "x"))!;
        if (Directory.Exists(dir))
            foreach (var file in Directory.EnumerateFiles(dir, Segment(prefix) + "*")) File.Delete(file);
        return Task.CompletedTask;
    }

    // Two removals of one folder that run together fail, for example a stop of an import and its sweep.
    private static void Remove(string dir)
    {
        lock (Removal)
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, recursive: true);
        }
    }

    private static string Root(string root) => Path.GetFullPath(root);

    /// <summary>Rejects an empty segment, "." and "..", and any path separator.</summary>
    private static string Segment(string value)
    {
        if (string.IsNullOrWhiteSpace(value) || value is "." or ".." || value.Contains("..")
            || value.IndexOfAny(['/', '\\', '\0', ':']) >= 0)
        {
            throw new ArgumentException($"Invalid path segment: '{value}'.");
        }

        return value;
    }
}
