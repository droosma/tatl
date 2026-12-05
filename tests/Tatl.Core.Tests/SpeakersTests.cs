using Tatl.Core;

namespace Tatl.Core.Tests;

public class SpeakersTests
{
    private static string Seven() => string.Join("\n", Enumerable.Range(1, 7).Select(i => $"[Guest-1]: {new string('x', i)}"));

    [Fact]
    public void GuestLabels_FirstSeenOrder_SkipsUnknown() =>
        Assert.Equal(["Guest-2", "Guest-1"], Speakers.GuestLabels("[Guest-2]: a\n[Guest-1]: b\n[Unknown]: c\n[Guest-2]: d"));

    [Fact]
    public void Pick_LongestFirst_AndPaging()
    {
        Assert.Equal([7, 6, 5, 4, 3], Speakers.Pick(Seven(), "Guest-1", 0).Select(e => e.Line));
        Assert.Equal([2, 1], Speakers.Pick(Seven(), "Guest-1", 5).Select(e => e.Line));
    }

    [Fact]
    public void Pick_ContextHasNoLineBeforeAtLineOne()
    {
        var e = Speakers.Pick("[Guest-1]: long line here\n[Guest-2]: b\n[Guest-1]: c", "Guest-1", 0)[0];
        Assert.Equal([1, 2], e.Context.Select(l => l.Line));
        Assert.Equal([1, 2, 3], Speakers.Pick("[Guest-2]: a\n[Guest-1]: b\n[Guest-2]: c", "Guest-1", 0)[0].Context.Select(l => l.Line));
    }

    [Fact]
    public void ApplyNames_ReplacesAtLineStartOnly()
    {
        var map = new SpeakerMap(new Dictionary<string, string?> { ["Guest-1"] = "Ann", ["Guest-2"] = null });
        var result = Speakers.ApplyNames("[Guest-1]: hi [Guest-1]: there\n[Guest-2]: yo\n[Unknown]: z", map);
        Assert.Equal("[Ann]: hi [Guest-1]: there\n[Guest-2]: yo\n[Unknown]: z", result);
    }

    [Fact]
    public void Parse_UnknownLabelAndLineNumbers() =>
        Assert.Equal([new SpeakerLine(2, "Unknown", "t")], Speakers.Parse("intro\n[Unknown]: t"));

    [Fact]
    public void AwaitingSpeakers_IsStep3() => Assert.Equal(3, RecordingSteps.Of(RecordingState.AwaitingSpeakers));
}
