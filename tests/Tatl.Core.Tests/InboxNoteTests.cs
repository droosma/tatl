using System.Text;
using Tatl.Core;
using YamlDotNet.Serialization;

namespace Tatl.Core.Tests;

public class InboxNoteTests
{
    private static readonly DateTimeOffset Dec16 = new(2026, 12, 16, 10, 0, 0, TimeSpan.Zero);
    private static readonly Uri Source = new("https://tatl.example.com/recording.html?id=1");

    private static Recording Rec(string title = "John", IReadOnlyList<string>? people = null, IReadOnlyList<string>? tags = null, DateTimeOffset? recorded = null) =>
        new(Guid.Parse("1a2b3c4d-0000-0000-0000-000000000000"), new TenantId("github", "1"), "a.m4a", "audio/mp4", 1, Dec16, recorded, title,
            people ?? [], tags ?? [], "", RecordingState.Done, null);

    private static Dictionary<string, object> Properties(byte[] note)
    {
        var text = Encoding.UTF8.GetString(note);
        Assert.StartsWith("---\n", text);
        var yaml = text[4..text.IndexOf("\n---\n", StringComparison.Ordinal)];
        return new DeserializerBuilder().Build().Deserialize<Dictionary<string, object>>(yaml);
    }

    private static IEnumerable<string> Values(object list) => ((List<object>)list).Cast<string>();

    public static TheoryData<string> HardValues => new()
    {
        "say \"hi\"", "it's", "Sync: part 2", "# heading", "launch 🚀", "line\nbreak\r\nand\ttab", "back\\slash \\n",
        new string('x', 300), "CON", "", " spaced ", "[a, b]", "{a: b}", "---", "null", "true", "2026-12-16", "a\u0001b\u007Fc\u0085d\u2028e\u2029f\uFEFFg\uFFFE",
    };

    [Theory, MemberData(nameof(HardValues))]
    public void Properties_give_the_same_values_back(string value)
    {
        var properties = Properties(InboxNote.Build(Rec(value, [value], [value]), value, "text", Source));

        Assert.Equal(value, properties["title"]);
        Assert.Equal([value], Values(properties["people"]));
        Assert.Equal([string.Concat(value.Select(c => char.IsWhiteSpace(c) ? '-' : c))], Values(properties["tags"]));
        if (string.IsNullOrWhiteSpace(value)) Assert.False(properties.ContainsKey("type"));
        else Assert.Equal(value, properties["type"]);
    }

    [Fact]
    public void Lone_surrogate_becomes_the_replacement_character() =>
        Assert.Equal("a\uFFFDb", Properties(InboxNote.Build(Rec("a\uD800b"), null, "", Source))["title"]);

    [Fact]
    public void Note_is_the_properties_then_the_text()
    {
        var note = InboxNote.Build(Rec("John", ["John", "Duncan"], ["vertimart", "Big Client"], Dec16.AddDays(-1)), "Meeting", "# Summary\n\n- ok\n", Source);

        Assert.Equal("""
            ---
            title: "John"
            date: 2026-12-15
            type: "Meeting"
            people: ["John", "Duncan"]
            tags: ["vertimart", "Big-Client"]
            source: "https://tatl.example.com/recording.html?id=1"
            tatl_id: "1a2b3c4d-0000-0000-0000-000000000000"
            ---
            # Summary

            - ok

            """.ReplaceLineEndings("\n"), Encoding.UTF8.GetString(note));
        Assert.Equal((byte)'-', note[0]);
    }

    [Fact]
    public void Empty_lists_and_no_type_are_left_out_and_the_date_falls_back_to_the_upload()
    {
        var properties = Properties(InboxNote.Build(Rec(), null, "text", Source));

        Assert.Equal(["title", "date", "source", "tatl_id"], properties.Keys);
        Assert.Equal("2026-12-16", properties["date"]);
    }

    [Theory]
    [InlineData("")]
    [InlineData("---\nnot: a property\n---\nbody")]
    [InlineData("\uFEFFfirst\r\nsecond  \n\n")]
    public void Text_is_unchanged_and_the_properties_stay_valid(string text)
    {
        var note = InboxNote.Build(Rec(), "Meeting", text, Source);

        Assert.Equal("John", Properties(note)["title"]);
        var after = Encoding.UTF8.GetString(note);
        Assert.Equal(text, after[(after.IndexOf("\n---\n", StringComparison.Ordinal) + 5)..]);
    }

    [Theory]
    [InlineData("John", "Meeting", "2026-12-16 - John - Meeting.md")]
    [InlineData("CON", null, "2026-12-16 - CON.md")]
    [InlineData("", null, "2026-12-16 - Recording.md")]
    [InlineData("a\"b: #c\nd 🚀", null, "2026-12-16 - a-b- #c-d 🚀.md")]
    [InlineData(" . John . ", null, "2026-12-16 - . John ..md")]
    [InlineData("x_VTI_y", null, "2026-12-16 - x-vti-y.md")]
    public void Name_is_the_download_name(string title, string? type, string expected) =>
        Assert.Equal(expected, InboxNote.Name(Rec(title), type));

    [Theory]
    [InlineData("", "x", 200)]
    [InlineData("", "🚀", 200)]
    [InlineData("a", "🚀", 199)]
    [InlineData("", "abc .", 199)]
    public void Long_name_is_cut_to_what_OneDrive_accepts(string start, string piece, int length)
    {
        var name = InboxNote.Name(Rec(start + string.Concat(Enumerable.Repeat(piece, 300))), "Meeting");

        Assert.Equal(length, name.Length);
        Assert.StartsWith("2026-12-16 - ", name);
        Assert.EndsWith(".md", name);
        Assert.False(name[..^3].EndsWith(' ') || name[..^3].EndsWith('.') || char.IsHighSurrogate(name[^4]));
    }
}
