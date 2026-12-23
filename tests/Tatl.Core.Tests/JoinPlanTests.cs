using System.Text;
using Tatl.Core;

namespace Tatl.Core.Tests;

public class JoinPlanTests
{
    private static readonly TenantId Tenant = new("github", "1");
    private static readonly TenantId OtherTenant = new("github", "2");

    private const long OneMinuteData = 32 * 60_000; // 16 kHz mono 16-bit: 32 bytes per ms

    private static readonly Guid ManifestId = new("11111111-1111-1111-1111-111111111111");

    private static Recording Rec(Guid? id = null, TenantId? tenant = null, RecordingState state = RecordingState.Done,
        DateTimeOffset? recordedAt = null, DateTimeOffset? uploadedAt = null, string title = "Title",
        string[]? attendees = null, string[]? tags = null, string locales = "en-US", Guid? typeId = null) =>
        new(id ?? Guid.NewGuid(), tenant ?? Tenant, "a.wav", "audio/wav", 1000,
            uploadedAt ?? new DateTimeOffset(2026, 12, 1, 12, 0, 0, TimeSpan.Zero), recordedAt, title,
            attendees ?? [], tags ?? [], locales, state, null, TypeId: typeId);

    private static JoinCandidate Cand(Recording recording, long wavBytes = 44 + OneMinuteData, bool joined = false) =>
        new(recording, wavBytes, joined);

    private static List<JoinCandidate> Pair(Recording a, Recording b) => [Cand(a), Cand(b)];

    [Fact]
    public void DurationMs_SubtractsHeader_AndDividesBy32()
    {
        Assert.Equal(1000, JoinPlan.DurationMs(44 + 32_000));
        Assert.Equal(0, JoinPlan.DurationMs(44));
        Assert.Equal(0, JoinPlan.DurationMs(10)); // a short or damaged file never goes negative
    }

    [Fact]
    public void Check_OnePart_IsTooFew() =>
        Assert.Equal(JoinRefusal.TooFew, JoinPlan.Check(Tenant, [Cand(Rec())]));

    [Fact]
    public void Check_TooFewComesFirst_EvenWithAnotherTenant() =>
        Assert.Equal(JoinRefusal.TooFew, JoinPlan.Check(Tenant, [Cand(Rec(tenant: OtherTenant))]));

    [Fact]
    public void Check_PartInConverting_IsNotConverted() =>
        Assert.Equal(JoinRefusal.NotConverted, JoinPlan.Check(Tenant, Pair(Rec(state: RecordingState.Converting), Rec())));

    [Theory]
    [InlineData(RecordingState.Uploaded)]
    [InlineData(RecordingState.Queued)]
    [InlineData(RecordingState.Converting)]
    public void Check_UnconvertedStates_AreNotConverted(RecordingState state) =>
        Assert.Equal(JoinRefusal.NotConverted, JoinPlan.Check(Tenant, Pair(Rec(state: state), Rec())));

    [Fact]
    public void Check_ZeroWavBytes_IsNotConverted_EvenWhenDone() =>
        Assert.Equal(JoinRefusal.NotConverted, JoinPlan.Check(Tenant, [Cand(Rec(), wavBytes: 0), Cand(Rec())]));

    [Theory]
    [InlineData(44)]  // header only, no audio
    [InlineData(10)]  // truncated
    public void Check_WavWithoutAudioData_IsNotConverted(long wavBytes) =>
        Assert.Equal(JoinRefusal.NotConverted, JoinPlan.Check(Tenant, [Cand(Rec(), wavBytes: wavBytes), Cand(Rec())]));

    [Fact]
    public void Check_JoinedOrPart_IsNested() =>
        Assert.Equal(JoinRefusal.Nested, JoinPlan.Check(Tenant, [Cand(Rec(), joined: true), Cand(Rec())]));

    [Fact]
    public void Check_OtherTenantComesBeforeNotConverted() =>
        Assert.Equal(JoinRefusal.OtherTenant,
            JoinPlan.Check(Tenant, Pair(Rec(tenant: OtherTenant, state: RecordingState.Converting), Rec())));

    [Fact]
    public void Check_FiveHoursPlusOneMs_IsTooLong()
    {
        long data = (5 * 60 * 60_000L + 1) * 32; // 5 h + 1 ms of 16 kHz mono 16-bit data, in two parts
        long half = data / 2;
        var parts = new[] { Cand(Rec(), wavBytes: 44 + half), Cand(Rec(), wavBytes: 44 + (data - half)) };
        Assert.Equal(JoinRefusal.TooLong, JoinPlan.Check(Tenant, parts));
    }

    [Fact]
    public void Check_FiveHours_IsTooLong_BecauseThe500MB_LimitBindsFirst()
    {
        // 5 h of 16 kHz mono 16-bit is about 576 MB, over the 500 MB Fast limit (DESIGN.md).
        long half = 5 * 60 * 60_000L * 32 / 2;
        var parts = new[] { Cand(Rec(), wavBytes: 44 + half), Cand(Rec(), wavBytes: 44 + half) };
        Assert.Equal(JoinRefusal.TooLong, JoinPlan.Check(Tenant, parts));
    }

    [Fact]
    public void Check_JoinedWavAt500MB_Passes()
    {
        long data = JoinPlan.MaxBytes - 44; // the joined WAV has one header; about 4.55 h, under 5 h
        var parts = new[] { Cand(Rec(), wavBytes: 44 + data / 2), Cand(Rec(), wavBytes: 44 + (data - data / 2)) };
        Assert.Null(JoinPlan.Check(Tenant, parts));
    }

    [Fact]
    public void Check_JoinedWavOneByteOver500MB_IsTooLong()
    {
        long data = JoinPlan.MaxBytes - 44 + 1; // still under 5 h of audio, so only the byte limit catches it
        var parts = new[] { Cand(Rec(), wavBytes: 44 + data / 2), Cand(Rec(), wavBytes: 44 + (data - data / 2)) };
        Assert.Equal(JoinRefusal.TooLong, JoinPlan.Check(Tenant, parts));
    }

    [Fact]
    public void Check_SameRecordingTwice_IsTooFew()
    {
        var rec = Rec();
        Assert.Equal(JoinRefusal.TooFew, JoinPlan.Check(Tenant, [Cand(rec), Cand(rec)]));
    }

    [Fact]
    public void Check_RepeatedRecordingBesideAnotherOne_IsTooFew()
    {
        var rec = Rec();
        Assert.Equal(JoinRefusal.TooFew, JoinPlan.Check(Tenant, [Cand(rec), Cand(rec), Cand(Rec())]));
    }

    [Fact]
    public void Check_TwoEligibleParts_ReturnsNull() =>
        Assert.Null(JoinPlan.Check(Tenant, Pair(Rec(), Rec())));

    [Fact]
    public void Build_AttendeesAreACaseInsensitiveUnion_KeepingTheFirstSpelling()
    {
        var details = JoinPlan.Build(Pair(Rec(attendees: ["Ann", "Bob"]), Rec(attendees: ["bob", "Cy"])));
        Assert.Equal(["Ann", "Bob", "Cy"], details.Attendees);
    }

    [Fact]
    public void Build_TagsAreAUnionInOrderOfFirstAppearance()
    {
        var details = JoinPlan.Build(Pair(Rec(tags: ["vertimart", "Acme"]), Rec(tags: ["acme", "Globex"])));
        Assert.Equal(["vertimart", "Acme", "Globex"], details.Tags);
    }

    [Fact]
    public void Build_OrdersByDate_AndTakesTitleLocalesAndRecordedAtFromTheEarliest()
    {
        var later = Rec(recordedAt: new DateTimeOffset(2026, 12, 2, 10, 0, 0, TimeSpan.Zero), title: "Later", locales: "nl-NL");
        var earlier = Rec(recordedAt: new DateTimeOffset(2026, 12, 2, 9, 0, 0, TimeSpan.Zero), title: "Earlier", locales: "en-US");
        var details = JoinPlan.Build([Cand(later), Cand(earlier)]);
        Assert.Equal([earlier.Id, later.Id], details.Order);
        Assert.Equal(new DateTimeOffset(2026, 12, 2, 9, 0, 0, TimeSpan.Zero), details.RecordedAt);
        Assert.Equal("Earlier", details.Title);
        Assert.Equal("en-US", details.Locales);
    }

    [Fact]
    public void Build_SameRecordedAt_OrdersByUploadedAt()
    {
        var at = new DateTimeOffset(2026, 12, 2, 9, 0, 0, TimeSpan.Zero);
        var second = Rec(recordedAt: at, uploadedAt: at.AddHours(2));
        var first = Rec(recordedAt: at, uploadedAt: at.AddHours(1));
        Assert.Equal([first.Id, second.Id], JoinPlan.Build(Pair(second, first)).Order);
    }

    [Fact]
    public void Build_SameTypeIdEverywhere_KeepsIt()
    {
        var type = Guid.NewGuid();
        Assert.Equal(type, JoinPlan.Build(Pair(Rec(typeId: type), Rec(typeId: type))).TypeId);
    }

    [Fact]
    public void Build_DifferentTypeId_GivesNull()
    {
        Assert.Null(JoinPlan.Build(Pair(Rec(typeId: Guid.NewGuid()), Rec(typeId: Guid.NewGuid()))).TypeId);
        Assert.Null(JoinPlan.Build(Pair(Rec(typeId: Guid.NewGuid()), Rec())).TypeId);
    }

    [Fact]
    public void Build_WithoutRecordedAt_UsesUploadedAtForTheOrder()
    {
        var at = new DateTimeOffset(2026, 12, 2, 9, 0, 0, TimeSpan.Zero);
        var newer = Rec(uploadedAt: at.AddHours(1));
        var older = Rec(uploadedAt: at);
        var details = JoinPlan.Build(Pair(newer, older));
        Assert.Equal([older.Id, newer.Id], details.Order);
        Assert.Equal(at, details.RecordedAt);
    }

    [Fact]
    public void JoinManifest_RoundTrips()
    {
        var parts = new List<JoinPart>
        {
            new(ManifestId, 1, 0, 61_000),
            new(Guid.NewGuid(), 2, 61_000, 59_000),
        };
        var bytes = JoinManifest.Serialize(parts);
        Assert.Equal("join.json", JoinManifest.Name);
        Assert.StartsWith("""{"parts":[""", Encoding.UTF8.GetString(bytes)); // the shape of DESIGN.md's artifact table
        Assert.Equal(parts, JoinManifest.Parse(bytes));
    }

    [Fact]
    public void JoinManifest_Parse_ReadsCamelCaseJson()
    {
        var parsed = JoinManifest.Parse(Encoding.UTF8.GetBytes(JsonManifestText()));
        Assert.Equal([new JoinPart(ManifestId, 1, 0, 61_000)], parsed);
    }

    private static string JsonManifestText() =>
        """{"parts":[{"recordingId":"11111111-1111-1111-1111-111111111111","number":1,"offsetMs":0,"durationMs":61000}]}""";
}
