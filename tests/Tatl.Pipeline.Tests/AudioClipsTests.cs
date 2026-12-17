using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline.Tests;

public class AudioClipsTests
{
    private static Phrase P(string text, long offset = 0, long dur = 0) => new(0, offset, dur, text);

    [Fact]
    public void LineSpans_skips_empty_phrases_and_repeats_the_span_per_line()
    {
        var spans = AudioClips.LineSpans([P("a", 0, 10), P("  ", 20, 5), P("b\nc", 30, 10)]);
        Assert.Equal([new ClipSpan(0, 10), new ClipSpan(30, 40), new ClipSpan(30, 40)], spans);
    }

    [Theory]
    [InlineData("a", "", "b\nc")]
    [InlineData("a\r\nb", " \n ", "c\rd\r\n\r\ne")]
    [InlineData("\n x \n", "y")]
    public void LineSpans_count_matches_the_formatted_line_count(params string[] texts)
    {
        var phrases = texts.Select((t, i) => P(t, i * 100, 50)).ToList();
        var lines = TranscriptFormatter.Format(phrases).TrimEnd('\n').Split('\n').Length;
        Assert.Equal(lines, AudioClips.LineSpans(phrases).Count);
    }

    private static byte[] Wav(int seconds, int rate = 16000)
    {
        var data = seconds * 32000;
        var m = new MemoryStream();
        var w = new BinaryWriter(m);
        w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(rate); w.Write(rate * 2); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(data);
        for (var i = 0; i < data; i++) w.Write((byte)(i / 32 / 1000)); // byte value = second index
        return m.ToArray();
    }

    private static async Task<byte[]> Cut(byte[] wav, long start, long end)
    {
        var o = new MemoryStream();
        await AudioClips.Cut(new MemoryStream(wav), new ClipSpan(start, end), o, default);
        return o.ToArray();
    }

    [Theory]
    [InlineData(2000, 3000, 1000, 4000)]
    [InlineData(0, 500, 0, 1500)]
    [InlineData(9000, 20000, 8000, 10000)]
    public async Task Cut_pads_and_clamps(long start, long end, long fromMs, long toMs)
    {
        var bytes = await Cut(Wav(10), start, end);
        var length = (int)((toMs - fromMs) * 32);
        Assert.Equal(44 + length, bytes.Length);
        Assert.Equal(length, BitConverter.ToInt32(bytes, 40));
        Assert.Equal(36 + length, BitConverter.ToInt32(bytes, 4));
        Assert.Equal(16000, BitConverter.ToInt32(bytes, 24));
        Assert.Equal((byte)(fromMs / 1000), bytes[44]);
    }

    [Fact]
    public async Task Cut_rejects_a_non_16k_source()
    {
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => Cut(Wav(2, 8000), 0, 1000));
        Assert.Contains("16 kHz", e.Message);
    }

    private static int? Sample(string label, params (string Label, long Ms, string Text)[] ls) =>
        AudioClips.SampleLine(ls.Select((l, i) => new SpeakerLine(i + 1, l.Label, l.Text)).ToList(), ls.Select(l => new ClipSpan(0, l.Ms)).ToList(), label);

    [Fact]
    public void SampleLine_prefers_3_to_8_s_then_most_text_then_nearest()
    {
        Assert.Equal(2, Sample("G", ("G", 2000, "a"), ("G", 5000, "b"), ("G", 20000, "c")));
        Assert.Equal(2, Sample("G", ("G", 4000, "short"), ("G", 6000, "much longer text")));
        Assert.Equal(1, Sample("G", ("G", 1000, "a"), ("G", 12000, "b")));
        Assert.Null(Sample("X", ("G", 5000, "a")));
    }
}
