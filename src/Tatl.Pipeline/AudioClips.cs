using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public readonly record struct ClipSpan(long StartMs, long EndMs);

public static class AudioClips
{
    public const long PadMs = 1000;
    public const long SampleMinMs = 3000, SampleMaxMs = 8000;
    private const int BytesPerMs = 32; // 16 kHz mono pcm_s16le

    /// <summary>The 1-based line of the voice sample of a label, or null when the label has no line.
    /// The line with the most text among the lines of 3 to 8 s, else the line with the duration nearest to that range. The lowest line wins a tie.</summary>
    public static int? SampleLine(IReadOnlyList<SpeakerLine> lines, IReadOnlyList<ClipSpan> spans, string label)
    {
        static long Distance(ClipSpan s) { var d = s.EndMs - s.StartMs; return d < SampleMinMs ? SampleMinMs - d : Math.Max(0, d - SampleMaxMs); }
        var best = lines.Where(l => l.Label == label && l.Line >= 1 && l.Line <= spans.Count)
            .OrderBy(l => Distance(spans[l.Line - 1]))
            .ThenBy(l => Distance(spans[l.Line - 1]) == 0 ? -l.Text.Length : 0)
            .ThenBy(l => l.Line)
            .FirstOrDefault();
        return best?.Line;
    }

    /// <summary>Line number (1-based) -> span. Built with the same rules as <see cref="TranscriptFormatter.Format"/>: skip phrases whose trimmed text is empty, one entry per line of a multi-line phrase.</summary>
    public static IReadOnlyList<ClipSpan> LineSpans(IReadOnlyList<Phrase> phrases)
    {
        var spans = new List<ClipSpan>();
        foreach (var p in phrases)
        {
            var text = p.Text.Trim();
            if (text.Length == 0) continue;
            var lines = text.ReplaceLineEndings("\n").Split('\n').Length;
            spans.AddRange(Enumerable.Repeat(new ClipSpan(p.OffsetMs, p.OffsetMs + p.DurationMs), lines));
        }

        return spans;
    }

    /// <summary>Writes a 16 kHz mono pcm_s16le WAV of [start - pad, end + pad], clamped to the data chunk. Validates the source format. The source must be seekable.</summary>
    public static async Task Cut(Stream wav, ClipSpan span, Stream output, CancellationToken ct)
    {
        var (dataStart, dataLength) = FindData(wav);
        var totalMs = dataLength / BytesPerMs;
        var start = Math.Clamp(span.StartMs - PadMs, 0, totalMs);
        var end = Math.Clamp(span.EndMs + PadMs, start, totalMs);
        var length = (int)((end - start) * BytesPerMs);

        var header = new MemoryStream(44);
        var w = new BinaryWriter(header);
        w.Write("RIFF"u8); w.Write(36 + length); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(length);
        await output.WriteAsync(header.ToArray(), ct);

        wav.Position = dataStart + start * BytesPerMs;
        var buffer = new byte[81920];
        for (var left = length; left > 0;)
        {
            var n = await wav.ReadAsync(buffer.AsMemory(0, Math.Min(buffer.Length, left)), ct);
            if (n == 0) throw new PipelineFailure(FailureCode.Internal, "audio.wav ended before its data chunk.");
            await output.WriteAsync(buffer.AsMemory(0, n), ct);
            left -= n;
        }
    }

    /// <summary>The data chunk position and length. Same size rule as <see cref="TranscriptFormatter.WavDuration"/>. Throws when the format is not 16 kHz mono 16-bit PCM.</summary>
    private static (long Start, long Length) FindData(Stream wav)
    {
        wav.Position = 0;
        var header = new byte[12];
        wav.ReadExactly(header);
        var chunk = new byte[8];
        var formatOk = false;
        while (wav.Read(chunk) == 8)
        {
            var size = BitConverter.ToUInt32(chunk, 4);
            if (chunk[0] == 'f' && chunk[1] == 'm' && chunk[2] == 't' && chunk[3] == ' ')
            {
                var fmt = new byte[Math.Max(16, (int)Math.Min(size, 64))];
                wav.ReadExactly(fmt);
                formatOk = BitConverter.ToUInt16(fmt, 0) == 1 && BitConverter.ToUInt16(fmt, 2) == 1
                    && BitConverter.ToUInt32(fmt, 4) == 16000 && BitConverter.ToUInt16(fmt, 14) == 16;
                wav.Seek(size + (size & 1) - fmt.Length, SeekOrigin.Current);
                continue;
            }

            if (chunk[0] == 'd' && chunk[1] == 'a' && chunk[2] == 't' && chunk[3] == 'a')
            {
                if (!formatOk) break;
                var left = wav.Length - wav.Position;
                return (wav.Position, size == 0 || size > left ? left : size);
            }

            wav.Seek(size + (size & 1), SeekOrigin.Current);
        }

        throw new PipelineFailure(FailureCode.Internal, formatOk ? "audio.wav has no data chunk." : "audio.wav is not 16 kHz mono 16-bit PCM.");
    }
}
