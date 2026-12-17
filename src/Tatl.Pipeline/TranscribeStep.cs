using System.Security.Cryptography;
using System.Text;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Sends audio.wav to Azure fast transcription and stores transcript.raw.txt.</summary>
public sealed class TranscribeStep(ISpeechConnectionStore connections, IFastTranscriptionClient client) : IPipelineStep
{
    public const string AudioArtifact = ConvertStep.ArtifactName;
    public const string ResponseArtifact = "speech.response.json";
    public const string TranscriptArtifact = "transcript.raw.txt";
    public const int MaxSpeakers = 10;

    public string Name => "transcribe";

    public RecordingState RunningState => RecordingState.Transcribing;

    public async Task<string> Fingerprint(StepContext ctx)
    {
        await using var wav = await OpenAudio(ctx);
        return await ComputeFingerprint(wav, ctx.Recording.Locales, ctx.Ct);
    }

    /// <summary>The one formula for the Transcribe fingerprint. The web host uses it to tell whether a transcript is outdated.</summary>
    public static async Task<string> ComputeFingerprint(Stream wav, string locales, CancellationToken ct)
    {
        var hash = Convert.ToHexString(await SHA256.HashDataAsync(wav, ct));
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
            $"{hash}|{string.Join(",", Locales(locales))}|{AzureFastTranscriptionClient.ApiVersion}|{MaxSpeakers}")));
    }

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        // The owner may still change the locales: wait for the confirm, so no Azure call is wasted.
        if (!rec.DetailsConfirmed) return new StepResult(TranscriptArtifact, RecordingState.AwaitingDetails);
        var connection = await connections.Get(rec.Tenant, ctx.Ct);
        var key = connection is null ? null : await connections.UnprotectKey(rec.Tenant, ctx.Ct);
        if (connection is null || key is null) throw new PipelineFailure(FailureCode.SpeechNotConfigured, "No Speech connection or key.");

        await using var wav = await OpenAudio(ctx);
        var duration = TranscriptFormatter.WavDuration(wav);
        var json = await client.Transcribe(new FastTranscriptionRequest(connection.Endpoint, key, wav, Locales(rec.Locales), MaxSpeakers), ctx.Ct);
        PipelineMetrics.SpeechAudio.Add(duration.TotalSeconds);
        // Store the response first: a truncated transcript can then be accepted without a second Azure call.
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, ResponseArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(json)), ctx.Ct);
        var phrases = TranscriptFormatter.ParseResponse(json);
        TranscriptFormatter.EnsureComplete(phrases, duration);
        UsageMetrics.AudioSeconds.Add(duration.TotalSeconds);

        await WriteTranscript(ctx.Artifacts, rec, phrases, ctx.Ct);
        return new StepResult(TranscriptArtifact);
    }

    public static async Task WriteTranscript(IArtifactStore artifacts, Recording rec, IReadOnlyList<Phrase> phrases, CancellationToken ct)
    {
        // The line numbers can change with a new transcript, so no transcript clip may outlive the old one.
        await artifacts.DeletePrefix(rec.Tenant, rec.Id, ClipKeys.TranscriptPrefix, ct);
        await artifacts.Write(rec.Tenant, rec.Id, TranscriptArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(TranscriptFormatter.Format(phrases))), ct);
    }

    private static string[] Locales(string locales) => locales.Split([',', ';', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    // The client needs a seekable stream to retry, so copy to a file-backed temp stream when the store gives none.
    public static async Task<Stream> OpenAudio(StepContext ctx)
    {
        var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, AudioArtifact, ctx.Ct)
            ?? throw new PipelineFailure(FailureCode.Internal, $"{AudioArtifact} is missing.");
        if (s.CanSeek) return s;
        await using (s)
        {
            var temp = new FileStream(Path.GetTempFileName(), FileMode.Create, FileAccess.ReadWrite, FileShare.None, 81920, FileOptions.DeleteOnClose | FileOptions.Asynchronous);
            await s.CopyToAsync(temp, ctx.Ct);
            temp.Position = 0;
            return temp;
        }
    }
}
