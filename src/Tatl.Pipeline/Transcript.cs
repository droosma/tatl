using System.Text;
using Tatl.Core;

namespace Tatl.Pipeline;

public sealed record FastTranscriptionRequest(Uri Endpoint, string Key, Stream Wav, IReadOnlyList<string> Locales, int MaxSpeakers = 10);

public sealed record Phrase(int? Speaker, long OffsetMs, long DurationMs, string Text);

public interface IFastTranscriptionClient
{
    Task<IReadOnlyList<Phrase>> Transcribe(FastTranscriptionRequest request, CancellationToken ct);
}

/// <summary>A step failure with a short reason code. The reason becomes the recording's failure reason.</summary>
public sealed class StepFailedException(string reason) : Exception(reason);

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

    /// <summary>Throws when the last phrase ends before <paramref name="threshold"/> of the audio. Phrases without timing are not checked.</summary>
    public static void EnsureComplete(IReadOnlyList<Phrase> phrases, TimeSpan audioDuration, double threshold = 0.85)
    {
        if (audioDuration <= TimeSpan.Zero || phrases.All(p => p.DurationMs == 0)) return;
        var lastEnd = phrases.Max(p => p.OffsetMs + p.DurationMs) / 1000.0;
        var covered = lastEnd / audioDuration.TotalSeconds;
        if (covered < threshold)
        {
            throw new StepFailedException($"Transcription appears truncated: speech ends at {lastEnd / 60:F1} min of {audioDuration.TotalMinutes:F1} min ({covered:P0} covered). Refusing to save a partial transcript.");
        }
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

        throw new StepFailedException("audio.wav has no data chunk.");
    }
}
