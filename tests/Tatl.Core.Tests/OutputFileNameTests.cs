using Tatl.Core;

namespace Tatl.Core.Tests;

public class OutputFileNameTests
{
    private static Recording Rec(string title, DateTimeOffset? recorded, DateTimeOffset uploaded) =>
        new(Guid.NewGuid(), new TenantId("github", "1"), "a.m4a", "audio/mp4", 1, uploaded, recorded, title, [], [], "", RecordingState.Done, null);

    private static readonly DateTimeOffset Dec5 = new(2026, 12, 5, 10, 0, 0, TimeSpan.Zero);

    [Fact] public void Dated_title_and_type() => Assert.Equal("2026-12-05 - Weekly sync - Meeting.md", OutputFileName.Of(Rec("Weekly sync", Dec5, Dec5), "Meeting"));
    [Fact] public void Falls_back_to_upload_date() => Assert.StartsWith("2026-12-04 - ", OutputFileName.Of(Rec("x", null, Dec5.AddDays(-1)), null));
    [Fact] public void Invalid_characters_become_dash() => Assert.Contains("a-b-c", OutputFileName.Of(Rec("a/b:c", Dec5, Dec5), null));
    [Fact] public void No_type() => Assert.Equal("2026-12-05 - Weekly sync.md", OutputFileName.Of(Rec("Weekly sync", Dec5, Dec5), null));
    [Fact] public void Empty_title() => Assert.Equal("2026-12-05 - Recording.md", OutputFileName.Of(Rec("  ", Dec5, Dec5), null));
}
