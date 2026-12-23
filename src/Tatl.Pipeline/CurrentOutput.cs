using System.Security.Cryptography;
using System.Text.Json;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>The owner's version of the output. Valid only while <paramref name="SourceSha256"/> is the hex SHA-256 of the output it was made from.</summary>
public sealed record EditedOutput(string SourceSha256, string Text);

/// <summary>The text to show. <paramref name="Version"/> is the hex SHA-256 of <paramref name="Utf8"/>.</summary>
public sealed record ShownOutput(byte[] Utf8, string Version, bool Edited);

/// <summary>The one rule for the output to show: the owner's version when it belongs to the present output.md, else output.md, else the legacy summary.md.</summary>
public static class CurrentOutput
{
    public const string EditedArtifact = "output.edited.json";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    /// <summary>Null when there is no output.</summary>
    public static async Task<ShownOutput?> Read(IArtifactStore artifacts, TenantId tenant, Guid recordingId, CancellationToken ct)
    {
        if (await Source(artifacts, tenant, recordingId, ct) is not { } source) return null;
        if (await ReadBytes(artifacts, tenant, recordingId, EditedArtifact, ct) is { } stored && Parse(stored) is { Text: not null } edit && edit.SourceSha256 == Hash(source))
        {
            var text = System.Text.Encoding.UTF8.GetBytes(edit.Text);
            return new ShownOutput(text, Hash(text), true);
        }

        return new ShownOutput(source, Hash(source), false);
    }

    /// <summary>Stores the owner's version of the present output. output.md does not change. False when there is no output.</summary>
    public static async Task<bool> Save(IArtifactStore artifacts, TenantId tenant, Guid recordingId, string text, CancellationToken ct)
    {
        if (await Source(artifacts, tenant, recordingId, ct) is not { } source) return false;
        var bytes = JsonSerializer.SerializeToUtf8Bytes(new EditedOutput(Hash(source), text), Json);
        await artifacts.Write(tenant, recordingId, EditedArtifact, new MemoryStream(bytes), ct);
        return true;
    }

    private static async Task<byte[]?> Source(IArtifactStore artifacts, TenantId tenant, Guid recordingId, CancellationToken ct) =>
        await ReadBytes(artifacts, tenant, recordingId, FinalizeStep.OutputArtifact, ct)
            ?? await ReadBytes(artifacts, tenant, recordingId, FinalizeStep.LegacyOutputArtifact, ct);

    private static async Task<byte[]?> ReadBytes(IArtifactStore artifacts, TenantId tenant, Guid recordingId, string name, CancellationToken ct)
    {
        await using var stream = await artifacts.OpenRead(tenant, recordingId, name, ct);
        if (stream is null) return null;
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }

    private static EditedOutput? Parse(byte[] bytes)
    {
        try { return JsonSerializer.Deserialize<EditedOutput>(bytes, Json); }
        catch (JsonException) { return null; } // A damaged file counts as no owner version.
    }
}
