using System.Text.Json;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Artifact reads and resume-state loading shared by the Claude steps.</summary>
internal static class StepArtifacts
{
    public static async Task<byte[]?> TryRead(StepContext ctx, string name)
    {
        await using var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, name, ctx.Ct);
        if (s is null) return null;
        var m = new MemoryStream();
        await s.CopyToAsync(m, ctx.Ct);
        return m.ToArray();
    }

    /// <summary>The first name that exists, or null.</summary>
    public static async Task<byte[]?> TryReadFirst(StepContext ctx, params string[] names)
    {
        foreach (var name in names)
            if (await TryRead(ctx, name) is { } bytes) return bytes;
        return null;
    }

    public static async Task<byte[]> Read(StepContext ctx, string name) =>
        await TryRead(ctx, name) ?? throw new PipelineFailure(FailureCode.Internal, $"{name} is missing.");

    /// <summary>The saved state, or null when it is missing, damaged or rejected by <paramref name="isValid"/> (any fingerprint change).</summary>
    public static async Task<T?> LoadState<T>(StepContext ctx, string name, Func<T, bool> isValid) where T : class
    {
        var bytes = await TryRead(ctx, name);
        if (bytes is null) return null;
        try { return JsonSerializer.Deserialize<T>(bytes) is { } state && isValid(state) ? state : null; }
        catch (JsonException) { return null; } // A damaged state is discarded.
    }

    public static Task WriteJson<T>(StepContext ctx, string name, T value) =>
        ctx.Artifacts.Write(ctx.Recording.Tenant, ctx.Recording.Id, name, new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(value)), ctx.Ct);
}
