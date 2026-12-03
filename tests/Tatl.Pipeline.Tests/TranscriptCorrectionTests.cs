using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public sealed class TranscriptCorrectionTests
{
    private static readonly string[] Two = ["L0001: [Guest-1]: first line", "L0002: [Guest-1]: second line"];

    private static (Func<string, CancellationToken, Task<ModelReply>> ask, List<string> calls) Fake(params object[] replies)
    {
        var calls = new List<string>();
        var queue = new Queue<object>(replies);
        return ((p, _) =>
        {
            calls.Add(p);
            var r = queue.Count > 0 ? queue.Dequeue() : "NO_CORRECTIONS";
            return Task.FromResult(r as ModelReply ?? new ModelReply((string)r, false));
        }, calls);
    }

    private static IReadOnlyList<string> Ten() => Enumerable.Range(1, 10).Select(i => $"L{i:D4}: [Guest-1]: line {i}").ToList();

    [Fact]
    public async Task NoCorrectionsKeepsChunk()
    {
        var (ask, calls) = Fake("NO_CORRECTIONS");
        var r = await TranscriptCorrection.CorrectChunk(Two, ask, default);
        Assert.Equal(Two, r.Lines);
        Assert.Empty(r.Changes);
        Assert.Single(calls);
    }

    [Fact]
    public async Task AppliesOnlyChangedLine()
    {
        var (ask, _) = Fake("L0002: [Guest-1]: fixed");
        var r = await TranscriptCorrection.CorrectChunk(Two, ask, default);
        Assert.Equal([Two[0], "L0002: [Guest-1]: fixed"], r.Lines);
        Assert.Equal(new CorrectionChange(2, Two[1], "L0002: [Guest-1]: fixed"), Assert.Single(r.Changes));
    }

    [Fact]
    public void NormalizesWrappedLines() =>
        Assert.Equal("L0002: a b\nL0003: c", TranscriptCorrection.Normalize("L0002: a\n b\nL0003: c"));

    [Theory]
    [InlineData("L0099: [Guest-1]: x")]
    [InlineData("L0001: [Guest-1]: a\nL0001: [Guest-1]: b")]
    [InlineData("L0001: [Guest-2]: x")]
    [InlineData("L0001: [Guest-1]:")]
    [InlineData("L0001: [Guest-1]: first line first line first line first line first line first line first line first line")]
    [InlineData("no label")]
    public async Task RejectedReplyRetriesInHalves(string reply)
    {
        var (ask, calls) = Fake(reply);
        var r = await TranscriptCorrection.CorrectChunk(Two, ask, default);
        Assert.Equal(Two, r.Lines);
        Assert.Equal(3, calls.Count);
        Assert.Equal("L0001: [Guest-1]: first line", calls[1]);
        Assert.Equal("L0002: [Guest-1]: second line", calls[2]);
    }

    [Fact]
    public async Task MoreThanHalfChangedRetriesInHalves()
    {
        var reply = string.Join("\n", Enumerable.Range(1, 6).Select(i => $"L{i:D4}: [Guest-1]: changed {i}"));
        var (ask, calls) = Fake(reply);
        var r = await TranscriptCorrection.CorrectChunk(Ten(), ask, default);
        Assert.Equal(Ten(), r.Lines);
        Assert.Equal(3, calls.Count);
    }

    [Fact]
    public void HalfChangedIsAccepted()
    {
        var reply = string.Join("\n", Enumerable.Range(1, 5).Select(i => $"L{i:D4}: [Guest-1]: changed {i}"));
        Assert.Equal(5, TranscriptCorrection.Apply(Ten(), reply)!.Changes.Count);
    }

    [Fact]
    public async Task AlwaysMalformedStopsAtDepthLimit()
    {
        var chunk = Enumerable.Range(1, 40).Select(i => $"L{i:D4}: [Guest-1]: line {i}").ToList();
        var calls = 0;
        var r = await TranscriptCorrection.CorrectChunk(chunk, (_, _) => { calls++; return Task.FromResult(new ModelReply("junk", false)); }, default);
        Assert.Equal(chunk, r.Lines);
        Assert.Equal(Enumerable.Range(1, 40), r.Skipped.OrderBy(x => x));
        Assert.True(calls < 32);
    }

    [Fact]
    public async Task TruncatedRetriesInHalves()
    {
        var (ask, calls) = Fake(new ModelReply("partial", true));
        var r = await TranscriptCorrection.CorrectChunk(Two, ask, default);
        Assert.Equal(Two, r.Lines);
        Assert.Empty(r.Skipped);
        Assert.Equal(3, calls.Count);
    }

    [Fact]
    public void LineEndingsAndFinalNewline()
    {
        var numbered = TranscriptCorrection.Number("a\r\nb\r\n");
        Assert.Equal(["L0001: a", "L0002: b"], numbered);
        Assert.Equal("a\nb\n", TranscriptCorrection.Unnumber(numbered, finalNewline: true));
        Assert.Equal("a\nb", TranscriptCorrection.Unnumber(numbered));
    }

    [Fact]
    public void SplitHasNoOverlapAndRespectsLimit()
    {
        var numbered = TranscriptCorrection.Number(string.Join("\n", Enumerable.Range(0, 600).Select(_ => new string('x', 90))));
        var chunks = TranscriptCorrection.Split(numbered);
        Assert.True(chunks.Count > 1);
        Assert.All(chunks, c => Assert.True(c.Sum(l => l.Length + 1) <= TranscriptCorrection.ChunkChars));
        Assert.Equal(numbered, chunks.SelectMany(c => c).ToList());
    }
}
