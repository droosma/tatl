using Tatl.Core;

namespace Tatl.Core.Tests;

public class InboxFolderTests
{
    [Theory]
    [InlineData("Inbox", "Inbox")]
    [InlineData("A/B/C", "A/B/C")]
    [InlineData("A/B/C/D", "A/B/C/D")]
    [InlineData("  Meetings / Inbox  ", "Meetings/Inbox")]
    [InlineData("/Inbox/", "Inbox")]
    [InlineData(" /Meeting notes/ ", "Meeting notes")]
    [InlineData("#1 100% .hidden 📥", "#1 100% .hidden 📥")]
    [InlineData("Console", "Console")]
    [InlineData("", "")]
    [InlineData("  ", "")]
    [InlineData("/", "")]
    [InlineData(null, "")]
    public void A_path_inside_the_folder_of_Tatl_is_taken(string? value, string folder)
    {
        Assert.True(InboxFolder.TryParse(value, out var parsed, out var reason));
        Assert.Equal((folder, (string?)null), (parsed, reason));
    }

    [Theory]
    [InlineData("..", "dots")]
    [InlineData("Inbox/../..", "dots")]
    [InlineData(".", "dots")]
    [InlineData("\\\\", "character")]
    [InlineData("a\\b", "character")]
    [InlineData("a:b", "character")]
    [InlineData("a*b", "character")]
    [InlineData("a?b", "character")]
    [InlineData("a\"b", "character")]
    [InlineData("a<b>", "character")]
    [InlineData("a|b", "character")]
    [InlineData("a\u0001b", "character")]
    [InlineData("A//B", "empty-name")]
    [InlineData("Inbox.", "trailing-dot")]
    [InlineData("a./b", "trailing-dot")]
    [InlineData("CON", "reserved")]
    [InlineData("Inbox/lpt1", "reserved")]
    [InlineData("desktop.ini", "reserved")]
    [InlineData("~$notes", "reserved")]
    [InlineData("a_vti_b", "reserved")]
    [InlineData("a/b/c/d/e", "too-deep")]
    public void A_name_that_OneDrive_refuses_or_that_leaves_the_folder_has_a_reason(string value, string reason)
    {
        Assert.False(InboxFolder.TryParse(value, out var folder, out var why));
        Assert.Equal(("", reason), (folder, why));
    }

    [Fact]
    public void A_lone_half_of_a_character_is_refused()
    {
        Assert.False(InboxFolder.TryParse("a" + '\ud800', out _, out var reason));
        Assert.Equal("character", reason);
    }

    [Fact]
    public void At_most_200_characters_are_taken()
    {
        Assert.True(InboxFolder.TryParse(new string('a', 200), out _, out _));
        Assert.False(InboxFolder.TryParse(new string('a', 100) + "/" + new string('b', 100), out _, out var reason));
        Assert.Equal("too-long", reason);
    }
}
