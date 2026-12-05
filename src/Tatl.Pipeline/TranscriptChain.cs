using System.Text;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>The transcript versions, newest first. A later step reads the newest one whose step applies now.</summary>
public static class TranscriptChain
{
    /// <summary>Newest first. A file here may be stale: use <see cref="Latest"/> to pick one.</summary>
    public static readonly string[] Order = [SpeakersStep.NamedArtifact, CorrectStep.CorrectedArtifact, TranscribeStep.TranscriptArtifact];

    /// <summary>The newest transcript without the named one. The corrected file counts only while the Correct step is on.</summary>
    // The runner reruns a step whose input changed before a later step reads, so "applies now" is enough to rule out a stale file.
    internal static async Task<(string Name, byte[] Bytes)> Input(StepContext ctx, IStepSettingsStore settings)
    {
        if ((await settings.Get(ctx.Recording.Tenant, PipelineSteps.Correct, ctx.Ct)).Enabled
            && await StepArtifacts.TryRead(ctx, CorrectStep.CorrectedArtifact) is { } corrected)
            return (CorrectStep.CorrectedArtifact, corrected);
        return (TranscribeStep.TranscriptArtifact, await StepArtifacts.TryRead(ctx, TranscribeStep.TranscriptArtifact)
            ?? throw new PipelineFailure(FailureCode.Internal, "No transcript artifact exists."));
    }

    public static async Task<(string Name, byte[] Bytes)> Latest(StepContext ctx, IStepSettingsStore settings)
    {
        var input = await Input(ctx, settings);
        // The named file counts only while the Speakers step applies (same test as SpeakersStep.Applies).
        if ((await settings.Get(ctx.Recording.Tenant, PipelineSteps.Speakers, ctx.Ct)).Enabled
            && ctx.Recording.Attendees.Count > 0
            && Speakers.GuestLabels(Encoding.UTF8.GetString(input.Bytes)).Count > 0
            && await StepArtifacts.TryRead(ctx, SpeakersStep.NamedArtifact) is { } named)
            return (SpeakersStep.NamedArtifact, named);
        return input;
    }
}
