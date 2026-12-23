using Tatl.Core;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class JoinNamesTests
{
    private static Phrase P(int speaker, int from, int to) => new(speaker, from * 1000L, (to - from) * 1000L, "x");

    private static (JoinPart, IReadOnlyList<Phrase>, IReadOnlyDictionary<string, string?>) Part(int offsetSeconds, string? name, int speaker, int from, int to) =>
        (new JoinPart(Guid.NewGuid(), 1, offsetSeconds * 1000L, 60_000), [P(speaker, from, to)], new Dictionary<string, string?> { [$"Guest-{speaker}"] = name });

    [Fact]
    public void A_label_takes_the_name_spoken_at_the_same_moment() =>
        Assert.Equal("Ann", JoinNames.Propose([P(1, 0, 10)], [Part(0, "Ann", 2, 0, 10)])["Guest-1"]);

    [Fact]
    public void The_longest_overlap_over_all_parts_wins() =>
        Assert.Equal("Bob", JoinNames.Propose([P(1, 0, 4), P(1, 60, 70)], [Part(0, "Ann", 1, 0, 4), Part(60, "Bob", 3, 0, 10)])["Guest-1"]);

    [Fact]
    public void A_tie_gives_no_entry() =>
        Assert.Empty(JoinNames.Propose([P(2, 0, 10)], [Part(0, "Ann", 1, 0, 5), Part(0, "Bob", 1, 5, 10)]));

    [Theory]
    [InlineData(null)]
    [InlineData("  ")]
    public void An_unnamed_speaker_with_the_most_overlap_gives_no_entry(string? name) =>
        Assert.Empty(JoinNames.Propose([P(2, 0, 600)], [Part(0, name, 8, 0, 599), Part(0, "Ann", 1, 599, 600)]));

    [Fact]
    public void A_name_with_more_overlap_than_an_unnamed_speaker_wins() =>
        Assert.Equal("Ann", JoinNames.Propose([P(2, 0, 10)], [Part(0, null, 8, 0, 4), Part(0, "Ann", 1, 4, 10)])["Guest-2"]);

    [Theory]
    [InlineData("Ann", 20, 30)]
    [InlineData(null, 0, 10)]
    public void No_overlap_or_only_a_null_name_gives_no_entry(string? name, int from, int to) =>
        Assert.Empty(JoinNames.Propose([P(3, 0, 10)], [Part(0, name, 1, from, to)]));
}
