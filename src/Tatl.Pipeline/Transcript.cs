using System.Text;
using System.Text.Json.Nodes;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record FastTranscriptionRequest(Uri Endpoint, string Key, Stream Wav, IReadOnlyList<string> Locales, int MaxSpeakers = 10, int MaxAttempts = 3, TimeSpan? Timeout = null);

public sealed record Phrase(int? Speaker, long OffsetMs, long DurationMs, string Text);

public interface IFastTranscriptionClient
{
    /// <summary>The raw JSON of the Speech response.</summary>
    Task<string> Transcribe(FastTranscriptionRequest request, CancellationToken ct);
}

public static class TranscriptFormatter
{
    public static string Format(IReadOnlyList<Phrase> phrases)
    {
        var sb = new StringBuilder();
        foreach (var p in phrases)
        {
            var text = p.Text.Trim();
            if (text.Length == 0) continue;
            sb.Append('[').Append(p.Speaker is { } s ? $"Guest-{s}" : "Unknown").Append("]: ").Append(text.ReplaceLineEndings("\n")).Append('\n');
        }

        return sb.ToString();
    }

    /// <summary>The fraction of the audio that the last phrase end reaches. 1 when the phrases have no timing.</summary>
    public static double Coverage(IReadOnlyList<Phrase> phrases, TimeSpan audio) =>
        audio <= TimeSpan.Zero || phrases.All(p => p.DurationMs == 0) ? 1 : phrases.Max(p => p.OffsetMs + p.DurationMs) / 1000.0 / audio.TotalSeconds;

    /// <summary>Throws <see cref="TruncatedTranscript"/> when the coverage is below <paramref name="threshold"/>.</summary>
    public static void EnsureComplete(IReadOnlyList<Phrase> phrases, TimeSpan audioDuration, double threshold = 0.85)
    {
        var coverage = Coverage(phrases, audioDuration);
        if (coverage < threshold) throw new TruncatedTranscript(coverage);
    }

    /// <summary>The phrases of a Speech response. Falls back to the combined phrases, and throws SpeechEmpty when there is no text.</summary>
    public static IReadOnlyList<Phrase> ParseResponse(string json)
    {
        var root = JsonNode.Parse(json)?.AsObject() ?? [];
        var phrases = (root["phrases"] as JsonArray ?? [])
            .Select(p => new Phrase((int?)p?["speaker"], (long?)p?["offsetMilliseconds"] ?? 0, (long?)p?["durationMilliseconds"] ?? 0, (string?)p?["text"] ?? ""))
            .ToList();
        if (phrases.Count > 0) return phrases;

        var combined = string.Join("\n", (root["combinedPhrases"] as JsonArray ?? []).Select(c => (string?)c?["text"] ?? "")).Trim();
        if (combined.Length == 0) throw new PipelineFailure(FailureCode.SpeechEmpty, "Transcription produced no output.");
        return [new Phrase(null, 0, 0, combined)];
    }

    /// <summary>Duration of a 16 kHz mono 16-bit WAV: data bytes / (16000 × 2).</summary>
    public static TimeSpan WavDuration(Stream wav)
    {
        var header = new byte[12];
        wav.ReadExactly(header);
        var chunk = new byte[8];
        while (wav.Read(chunk) == 8)
        {
            var size = BitConverter.ToUInt32(chunk, 4);
            if (chunk[0] == 'd' && chunk[1] == 'a' && chunk[2] == 't' && chunk[3] == 'a')
            {
                // A streamed WAV can carry 0 or 0xFFFFFFFF as the size. Use what is left in the file.
                var left = wav.Length - wav.Position;
                return TimeSpan.FromSeconds((size == 0 || size > left ? left : size) / 32000.0);
            }

            wav.Seek(size + (size & 1), SeekOrigin.Current);
        }

        throw new PipelineFailure(FailureCode.Internal, "audio.wav has no data chunk.");
    }
}
