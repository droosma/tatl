using Tatl.Core;

namespace Tatl.Core.Tests;

public class RecordingValidatorTests
{
    private static RecordingPatch P(string? title = null, string[]? attendees = null, string[]? tags = null, string? locales = null) =>
        new(null, false, title, attendees, tags, locales);

    [Fact]
    public void Valid_patch_and_empty_patch_pass()
    {
        Assert.Empty(RecordingValidator.Validate(P("Title", ["Jan"], ["vertimart"], "nl-NL,en-US")));
        Assert.Empty(RecordingValidator.Validate(P()));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void Blank_title_fails(string title) => Assert.Contains("title: must be 1 to 200 characters.", RecordingValidator.Validate(P(title)));

    [Fact]
    public void Title_of_201_characters_fails() => Assert.Single(RecordingValidator.Validate(P(new string('a', 201))));

    [Theory]
    [InlineData("nl")]
    [InlineData("nl-nl")]
    [InlineData("nl-NL,en")]
    [InlineData("")]
    public void Bad_locales_fail(string locales) => Assert.Single(RecordingValidator.Validate(P(locales: locales)));

    [Fact]
    public void Twenty_one_tags_fail() =>
        Assert.Contains("tags: at most 20.", RecordingValidator.Validate(P(tags: [.. Enumerable.Range(0, 21).Select(i => "t" + i)])));

    [Theory]
    [InlineData("Upper")]
    [InlineData(" pad")]
    [InlineData("")]
    public void Bad_tags_fail(string tag) => Assert.NotEmpty(RecordingValidator.Validate(P(tags: [tag])));

    [Fact]
    public void Thirty_one_attendees_fail() =>
        Assert.Contains("attendees: at most 30.", RecordingValidator.Validate(P(attendees: [.. Enumerable.Range(0, 31).Select(i => "a" + i)])));
}
