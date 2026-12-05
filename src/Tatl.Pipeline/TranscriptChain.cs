using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>The transcript versions, newest first. A later step reads the newest one that exists.</summary>
public static class TranscriptChain
{
    /// <summary>Newest first.</summary>
    public static readonly string[] Order = [SpeakersStep.NamedArtifact, CorrectStep.CorrectedArtifact, TranscribeStep.TranscriptArtifact];

    public static async Task<(string Name, byte[] Bytes)> Latest(StepContext ctx)
    {
        foreach (var name in Order)
            if (await StepArtifacts.TryRead(ctx, name) is { } bytes) return (name, bytes);
        throw new PipelineFailure(FailureCode.Internal, $"No transcript artifact exists ({string.Join(", ", Order)}).");
    }
}
