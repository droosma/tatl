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

    private static readonly string[] Labels = ["Guest-1", "Guest-2"];
    private static Dictionary<string, string?> Map(params (string, string?)[] p) => p.ToDictionary(x => x.Item1, x => x.Item2);

    [Theory]
    [InlineData(new string[0], new[] { "Ann" }, true)] // an attendee added, no names
    [InlineData(new[] { "Ann" }, new[] { "Ann", "Bob" }, true)]
    [InlineData(new[] { "Ann", "Bob" }, new[] { "Bob", "Ann" }, false)] // order only
    [InlineData(new[] { "Ann", "Bob" }, new[] { "Ann" }, false)] // removed, no label
    [InlineData(new[] { "Ann" }, new string[0], false)] // none left
    public void Start_on_save_without_a_map(string[] before, string[] after, bool start) =>
        Assert.Equal(start, SpeakerStart.OnSave(before, after, Labels, Map()));

    [Fact]
    public void Start_on_save_with_a_map_and_without_labels()
    {
        var all = Map(("Guest-1", "Ann"), ("Guest-2", "Bob"));
        Assert.False(SpeakerStart.OnSave(["Ann", "Bob"], ["Ann", "Bob", "Eva"], Labels, all)); // every label has a name
        Assert.True(SpeakerStart.OnSave(["Ann", "Bob"], ["Ann", "Eva"], Labels, all)); // Bob had a label
        Assert.True(SpeakerStart.OnSave(["Ann"], ["Eva"], Labels, Map(("Guest-1", "Ann")))); // replaced
        Assert.False(SpeakerStart.OnSave(["Ann"], ["Ann", "Eva"], [], Map())); // no Guest label
        Assert.True(SpeakerStart.OnSave(["Ann"], ["Ann", "Eva"], Labels, Map(("Guest-1", "Ann")))); // Guest-2 has no name
    }

    [Fact]
    public void A_name_of_a_removed_attendee_counts_as_no_name() =>
        Assert.Equal(["Guest-1"], SpeakerStart.Unnamed(["Guest-1"], Map(("Guest-1", "Ann")), ["Eva"]));
}
