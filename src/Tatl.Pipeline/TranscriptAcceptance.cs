using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public static class TranscriptAcceptance
{
    /// <summary>
    /// Builds transcript.raw.txt from the stored Speech response, with no Azure call, then marks the step valid and the recording Done.
    /// False when the stored response or the audio is missing.
    /// </summary>
    public static async Task<bool> Accept(Recording rec, IArtifactStore artifacts, IStepStore steps, IRecordingRepository recordings, CancellationToken ct)
    {
        await using var response = await artifacts.OpenRead(rec.Tenant, rec.Id, TranscribeStep.ResponseArtifact, ct);
        if (response is null) return false;
        string json;
        using (var reader = new StreamReader(response)) json = await reader.ReadToEndAsync(ct);

        await using var wav = await artifacts.OpenRead(rec.Tenant, rec.Id, TranscribeStep.AudioArtifact, ct);
        if (wav is null) return false;
        var fingerprint = await TranscribeStep.ComputeFingerprint(wav, rec.Locales, ct);

        await TranscribeStep.WriteTranscript(artifacts, rec, TranscriptFormatter.ParseResponse(json), ct);
        await steps.Put(rec.Tenant, new StepRecord(rec.Id, "transcribe", fingerprint + StepRecord.AcceptedSuffix, TranscribeStep.TranscriptArtifact, DateTimeOffset.UtcNow), ct);
        // Only a still-Failed recording: a Retry that started in between wins.
        return await recordings.SetState(rec.Id, RecordingState.Done, null, null, RecordingState.Failed, ct);
    }
}
