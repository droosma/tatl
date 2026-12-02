using Tatl.Core;

namespace Tatl.Core.Tests;

public class RecordingFileNameTests
{
    private static readonly TimeZoneInfo Ams = TimeZoneInfo.FindSystemTimeZoneById("Europe/Amsterdam");
    private static readonly DateTimeOffset Ref = new(2026, 12, 2, 10, 0, 0, TimeSpan.FromHours(1));

    [Theory]
    [InlineData("Oplevering Kozijnen 261022_140822.m4a", "2026-10-22T14:08:22+02:00", "Oplevering Kozijnen")]
    [InlineData("20 Oct at 13-39.m4a", "2026-10-20T13:39:00+02:00", "20 Oct at 13-39")]
    [InlineData("20 Dec at 13-39.m4a", "2025-12-20T13:39:00+01:00", "20 Dec at 13-39")]
    [InlineData("meeting.m4a", null, "meeting")]
    [InlineData("x 261399_250000.m4a", null, "x 261399_250000")]
    [InlineData("261022_140822.m4a", null, "261022_140822")]
    [InlineData("261025_023000 x.m4a", null, "261025_023000 x")]
    [InlineData("x 261025_023000.m4a", "2026-10-25T02:30:00+02:00", "x")]
    [InlineData("x 261026_023000.m4a", "2026-10-26T02:30:00+01:00", "x")]
    public void Parse(string file, string? expectedAt, string title)
    {
        var p = RecordingFileName.Parse(file, Ref, Ams);
        Assert.Equal(expectedAt is null ? null : DateTimeOffset.Parse(expectedAt), p.RecordedAt);
        if (expectedAt is not null) Assert.Equal(DateTimeOffset.Parse(expectedAt).Offset, p.RecordedAt!.Value.Offset);
        Assert.Equal(title, p.Title);
    }
}
