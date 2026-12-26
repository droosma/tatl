using System.Text;

namespace Tatl.Core.Tests;

public class ExportFormatTests
{
    private const string Hard = "Overleg één \"Vertimart\" 🧚\r\nregel twee";
    private static readonly DateTimeOffset At = new(2026, 12, 16, 9, 30, 0, TimeSpan.FromHours(1));
    private static readonly Guid Id = Guid.Parse("1a2b3c4d-0000-4000-8000-000000000001");

    private static ExportedRecording Sample() => new(1, Id, Hard, At, At.AddHours(-1), ["Zoë", Hard], ["vertimart"], "nl-NL",
        RecordingState.Failed, "claude-failed", 0.5, true, Guid.NewGuid(), At, "John overleg.m4a", "audio/mp4", 3,
        [new RecordingPart(1, "John overleg.m4a", "audio/mp4", 3)], [new ExportedStep("convert", "f1", "audio.wav", At)], [Guid.NewGuid()],
        [new ExportedFile("original.m4a", 3, "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81")]);

    private static T Back<T>(T value) => ExportFormat.Read<T>(new MemoryStream(ExportFormat.Write(value)));

    private static void Same<T>(T value) => Assert.Equal(ExportFormat.Write(value), ExportFormat.Write(Back(value)));

    [Fact]
    public void A_recording_goes_to_json_and_back_without_a_loss()
    {
        var sample = Sample();
        var back = Back(sample);

        Assert.Equal(sample with { Attendees = [], Tags = [], Parts = [], Steps = [], JoinedFrom = [], Files = [] },
            back with { Attendees = [], Tags = [], Parts = [], Steps = [], JoinedFrom = [], Files = [] });
        Assert.Equal(sample.Attendees, back.Attendees);
        Assert.Equal(sample.Tags, back.Tags);
        Assert.Equal(sample.Parts, back.Parts);
        Assert.Equal(sample.Steps, back.Steps);
        Assert.Equal(sample.JoinedFrom, back.JoinedFrom);
        Assert.Equal(sample.Files, back.Files);
        Assert.Equal(sample.RecordedAt!.Value.Offset, back.RecordedAt!.Value.Offset);
    }

    [Fact]
    public void The_other_records_go_to_json_and_back_without_a_loss()
    {
        Same(new ExportManifest(1, "0.3.0", At, 2, 1));
        Same(new ExportedTypes(1, [new ExportedType(Id, Hard, Hard, null, At)]));
        Same(new ExportedStepSettings(1, [new StepSetting("output", true, "sonnet")]));
        Same(new ExportedSpeech(1, "https://x.cognitiveservices.azure.com/"));
        Same(new ExportedSpeech(1, null));
        Assert.Equal(Hard, Back(new ExportedTypes(1, [new ExportedType(Id, Hard, Hard, Hard, At)])).Types[0].Instructions);
    }

    [Fact]
    public void The_json_has_format_camel_case_names_and_a_state_name()
    {
        var json = Encoding.UTF8.GetString(ExportFormat.Write(Sample()));

        Assert.StartsWith("{\n  \"format\": 1,\n  \"id\": ", json);
        Assert.Contains("\"state\": \"Failed\"", json);
    }

    private static ExportProblem Refused(string json) =>
        Assert.Throws<ExportFormatException>(() => ExportFormat.Read<ExportedRecording>(new MemoryStream(Encoding.UTF8.GetBytes(json)))).Problem;

    private static string Json(string from, string to)
    {
        var json = Encoding.UTF8.GetString(ExportFormat.Write(Sample() with { Title = "t", Attendees = ["a"] }));
        Assert.Contains(from, json);
        return json.Replace(from, to);
    }

    [Fact]
    public void A_higher_format_is_refused_with_its_own_reason_also_when_the_shape_changed()
    {
        Assert.Equal(ExportProblem.NewerFormat, Refused("{\"format\":2}"));
        Assert.Equal(ExportProblem.NewerFormat, Refused(Json("\"state\": \"Failed\"", "\"state\": \"Dreaming\"").Replace("\"format\": 1", "\"format\": 7")));
    }

    [Fact]
    public void Unknown_fields_are_ignored()
    {
        var json = Json("\"format\": 1,", "\"format\": 1, \"later\": {\"a\": [null]},");

        Assert.Equal("t", ExportFormat.Read<ExportedRecording>(new MemoryStream(Encoding.UTF8.GetBytes(json))).Title);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("{\"format\":1")]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("{}")]
    [InlineData("{\"format\":\"1\"}")]
    [InlineData("{\"format\":0}")]
    [InlineData("{\"format\":1.5}")]
    [InlineData("{\"format\":1}")]
    public void A_file_without_a_usable_content_is_damaged(string json) => Assert.Equal(ExportProblem.Damaged, Refused(json));

    [Theory]
    [InlineData("\"title\": \"t\"", "\"title\": null")]
    [InlineData("\"title\": \"t\"", "\"title\": 5")]
    [InlineData("\"title\": \"t\"", "\"title\": \"\\ud800\"")]
    [InlineData("\"title\": \"t\",", "")]
    [InlineData("\"state\": \"Failed\"", "\"state\": \"Dreaming\"")]
    [InlineData("\"state\": \"Failed\"", "\"state\": 6")]
    [InlineData("\"a\"", "null")]
    public void A_wrong_value_is_damaged(string from, string to) => Assert.Equal(ExportProblem.Damaged, Refused(Json(from, to)));

    private static Recording Titled(string title, Guid? id = null) => new(id ?? Id, TenantId.Parse("github:1"), "a.m4a", "audio/mp4", 1,
        At.AddDays(3), At, title, [], [], "", RecordingState.Done, null);

    [Theory]
    [InlineData("John overleg", "John overleg")]
    [InlineData("CON", "CON")]
    [InlineData("Ends with a dot.", "Ends with a dot")]
    [InlineData("a/b:c?", "a-b-c-")]
    [InlineData("<a>\\\"b\"|*", "-a---b---")]
    [InlineData("two\r\nlines\tand\0more", "two lines and more")]
    [InlineData("wait... what", "wait. what")]
    [InlineData("Één 🧚", "Één 🧚")]
    [InlineData("", "Recording")]
    [InlineData(" . . ", "Recording")]
    public void The_folder_name_holds_date_title_and_id(string title, string expected) =>
        Assert.Equal($"2026-12-16 {expected} (1a2b3c4d)", ExportFormat.FolderOf(Titled(title)));

    [Fact]
    public void The_folder_name_takes_the_upload_date_when_there_is_no_recording_date() =>
        Assert.StartsWith("2026-12-19 ", ExportFormat.FolderOf(Titled("x") with { RecordedAt = null }));

    [Theory]
    [InlineData("a")]
    [InlineData("🧚")]
    [InlineData("é")]
    public void The_folder_name_has_a_length_limit_and_cuts_no_character(string character)
    {
        var folder = ExportFormat.FolderOf(Titled(string.Concat(Enumerable.Repeat(character, 300))));
        var title = folder["2026-12-16 ".Length..^" (1a2b3c4d)".Length];

        Assert.InRange(title.Length, 59, 60);
        Assert.Equal(string.Concat(Enumerable.Repeat(character, title.Length / character.Length)), title);
        Assert.True(Encoding.UTF8.GetByteCount(folder) <= 255);
    }

    [Fact]
    public void Two_equal_titles_on_one_day_get_two_folders() =>
        Assert.NotEqual(ExportFormat.FolderOf(Titled("Daily", Guid.NewGuid())), ExportFormat.FolderOf(Titled("Daily", Guid.NewGuid())));

    [Theory]
    [InlineData("original")]
    [InlineData("original.m4a")]
    [InlineData("original.2.wav")]
    [InlineData("original.12")]
    [InlineData("original.tmp")]
    [InlineData("audio.wav")]
    [InlineData("output.edited.json")]
    public void Includes_the_files_of_a_recording(string name) => Assert.True(ExportFormat.Includes(name));

    [Theory]
    [InlineData("clip.speakers.3.wav")]
    [InlineData("trial.key")]
    [InlineData("trial.output.md")]
    [InlineData("x.tmp")]
    [InlineData("output.md.0123456789abcdef0123456789abcdef.tmp")]
    [InlineData("original.0123456789abcdef0123456789abcdef.tmp")]
    [InlineData("original.m4a.0123456789abcdef0123456789abcdef.tmp")]
    [InlineData("../x")]
    [InlineData("../original.m4a")]
    [InlineData("original.m4a\n")]
    [InlineData("Output.md")]
    [InlineData("unknown.txt")]
    [InlineData("")]
    public void Leaves_out_every_other_name(string name) => Assert.False(ExportFormat.Includes(name));
}
