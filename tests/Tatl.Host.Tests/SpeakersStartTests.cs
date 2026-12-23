using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

/// <summary>#435: a save of attendees on a Done recording starts the Speakers step, and the button "Match speakers" does the same.</summary>
[Collection("UsageMetrics")]
public class SpeakersStartTests : IDisposable
{
    private sealed class MemorySteps : IStepStore
    {
        public readonly Dictionary<string, StepRecord> Records = [];
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Records.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Records[r.Step] = r; return Task.CompletedTask; }
    }

    private const string Transcript = "[Guest-1]: one\n[Guest-2]: two\n[Guest-3]: three\n";
    private static readonly TenantId Owner = new("github", "1");
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly MemorySteps steps = new();
    private readonly InMemoryStepSettingsStore settings = new();
    private readonly Tatl.Adapters.DiskArtifactStore store;
    private readonly WebApplicationFactory<Program> host;

    public SpeakersStartTests()
    {
        store = new Tatl.Adapters.DiskArtifactStore(root);
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<IStepStore>(steps));
                services.Replace(ServiceDescriptor.Singleton<IStepSettingsStore>(settings));
            }));
    }

    public void Dispose()
    {
        host.Dispose();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    private async Task<HttpClient> SignedIn(string userId = "1")
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private async Task<Recording> Add(RecordingState state = RecordingState.Done, string[]? attendees = null, string? map = null, string transcript = Transcript)
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync", attendees ?? [], [], "", state, null);
        recordings.Items[r.Id] = r;
        await Write(r, "transcript.corrected.txt", transcript);
        await Write(r, "speakers.proposal.json", "[]");
        if (map is not null) await Write(r, "speakers.json", map);
        return r;
    }

    private Task Write(Recording r, string name, string content) => store.Write(r.Tenant, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);

    private async Task<JsonElement> Patch(Recording r, params string[] attendees)
    {
        var res = await (await SignedIn()).PatchAsJsonAsync($"/api/recordings/{r.Id}", new { attendees });
        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
        return await res.Content.ReadFromJsonAsync<JsonElement>();
    }

    private RecordingState State(Recording r) => recordings.Items[r.Id].State;

    [Fact]
    public async Task A_new_attendee_on_a_Done_recording_queues_it_and_drops_the_old_proposals()
    {
        var r = await Add();
        var view = await Patch(r, "Ann");
        Assert.Equal(RecordingState.Queued, State(r));
        Assert.Equal("Queued", view.GetProperty("state").GetString());
        Assert.False(File.Exists(store.LocalPath(r.Tenant, r.Id, "speakers.proposal.json")));
        Assert.Equal(["Ann"], recordings.Items[r.Id].Attendees);
    }

    [Fact]
    public async Task Taking_off_an_attendee_that_has_a_label_queues_it_and_drops_the_proposals()
    {
        var r = await Add(attendees: ["Ann", "Bob"], map: """{"Guest-1":"Ann","Guest-2":"Bob"}""");
        await Patch(r, "Bob");
        Assert.Equal(RecordingState.Queued, State(r));
        Assert.False(File.Exists(store.LocalPath(r.Tenant, r.Id, "speakers.proposal.json")));
        Assert.Equal(["Bob"], recordings.Items[r.Id].Attendees);
    }

    [Fact]
    public async Task A_replaced_attendee_that_the_map_gave_to_a_label_starts_the_step()
    {
        var r = await Add(attendees: ["Ann", "Bob", "Cy"], map: """{"Guest-1":"Ann","Guest-2":"Bob","Guest-3":"Cy"}""");
        await Patch(r, "Eva", "Bob", "Cy");
        Assert.Equal(RecordingState.Queued, State(r));
        Assert.Equal("""{"Guest-1":"Ann","Guest-2":"Bob","Guest-3":"Cy"}""", await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json"))); // names stay in the file
    }

    [Theory]
    [InlineData("Weekly sync", "Ann,Bob")] // other fields only: the attendees do not change
    public async Task No_start_when_the_attendees_do_not_change(string title, string attendees)
    {
        var r = await Add(attendees: attendees.Split(','));
        var res = await (await SignedIn()).PatchAsJsonAsync($"/api/recordings/{r.Id}", new { title });
        Assert.Equal(HttpStatusCode.OK, res.StatusCode);
        await Patch(r, "Bob", "Ann"); // order only
        Assert.Equal(RecordingState.Done, State(r));
    }

    [Fact]
    public async Task No_start_when_an_attendee_without_a_label_is_removed_or_every_label_has_a_name()
    {
        var r = await Add(attendees: ["Ann", "Bob"], map: """{"Guest-1":"Ann"}""");
        await Patch(r, "Ann");
        Assert.Equal(RecordingState.Done, State(r));

        var named = await Add(attendees: ["Ann", "Bob", "Cy"], map: """{"Guest-1":"Ann","Guest-2":"Bob","Guest-3":"Cy"}""");
        await Patch(named, "Ann", "Bob", "Cy", "Eva");
        Assert.Equal(RecordingState.Done, State(named));
    }

    [Fact]
    public async Task No_start_without_a_guest_label_when_not_Done_when_no_attendee_is_left_or_when_the_step_is_off()
    {
        var plain = await Add(transcript: "[Ann]: hi\n");
        await Patch(plain, "Ann");
        Assert.Equal(RecordingState.Done, State(plain));

        var busy = await Add(RecordingState.Writing);
        await Patch(busy, "Ann");
        Assert.Equal(RecordingState.Writing, State(busy));

        var empty = await Add(attendees: ["Ann"]);
        await Patch(empty);
        Assert.Equal(RecordingState.Done, State(empty));

        settings.Set(PipelineSteps.Speakers, false, "sonnet");
        var off = await Add();
        var view = await Patch(off, "Ann");
        Assert.Equal(RecordingState.Done, State(off));
        Assert.False(view.GetProperty("speakersCanStart").GetBoolean());
    }

    [Fact]
    public async Task A_live_job_does_not_fail_the_save()
    {
        recordings.LiveJob = true;
        var r = await Add();
        var view = await Patch(r, "Ann");
        Assert.Equal("Done", view.GetProperty("state").GetString());
        Assert.Equal(["Ann"], recordings.Items[r.Id].Attendees);
    }

    [Fact]
    public async Task The_button_shows_for_a_Done_recording_that_never_ran_the_step_and_starts_it()
    {
        var r = await Add(attendees: ["Ann", "Bob", "Cy"]);
        var client = await SignedIn();
        Assert.True((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("speakersCanStart").GetBoolean());
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/start", null)).StatusCode);
        Assert.Equal([r.Id], recordings.Retried);
        Assert.Equal(RecordingState.Queued, State(r));
    }

    [Fact]
    public async Task The_button_is_not_there_after_an_earlier_run_without_attendees_or_when_every_label_has_a_name()
    {
        var client = await SignedIn();
        var ran = await Add(attendees: ["Ann"]);
        steps.Records["speakers"] = new StepRecord(ran.Id, "speakers", "x", "transcript.named.txt", DateTimeOffset.UtcNow);
        var view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{ran.Id}");
        Assert.False(view.GetProperty("speakersCanStart").GetBoolean());
        Assert.True(view.GetProperty("speakersDone").GetBoolean()); // "Match speakers again"
        steps.Records.Clear();
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{(await Add()).Id}/speakers/start", null)).StatusCode);
        var named = await Add(attendees: ["Ann", "Bob", "Cy"], map: """{"Guest-1":"Ann","Guest-2":"Bob","Guest-3":"Cy"}""");
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{named.Id}")).GetProperty("speakersCanStart").GetBoolean());
    }

    [Fact]
    public async Task No_run_replaces_the_owners_version_without_a_yes()
    {
        var r = await Add(attendees: ["Ann"]);
        await Write(r, "output.md", "# Tatl");
        Assert.True(await CurrentOutput.Save(store, r.Tenant, r.Id, "# Mine", default));
        var client = await SignedIn();

        await Patch(r, "Ann", "Bob");
        Assert.Equal(RecordingState.Done, State(r));
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/start", null)).StatusCode);
        steps.Records["speakers"] = new StepRecord(r.Id, "speakers", "x", "transcript.named.txt", DateTimeOffset.UtcNow);
        var reopen = await client.PostAsync($"/api/recordings/{r.Id}/speakers/reopen", null);
        Assert.Equal("output-edited", (await reopen.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString());
        Assert.Equal(RecordingState.Done, State(r));
        Assert.Empty(recordings.Retried);

        steps.Records.Clear();
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/speakers/start?replaceEdits=true", null)).StatusCode);
        Assert.Equal(RecordingState.Queued, State(r));
    }

    [Fact]
    public async Task A_skip_keeps_the_earlier_names()
    {
        var map = """{"Guest-1":"Ann"}""";
        var r = await Add(RecordingState.AwaitingSpeakers, ["Ann", "Eva"], map);
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn()).PostAsync($"/api/recordings/{r.Id}/speakers/skip", null)).StatusCode);
        Assert.Equal(map, await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json")));
    }

    [Fact]
    public async Task A_save_that_changes_no_name_keeps_the_map_and_a_real_change_writes_it()
    {
        var map = """{"Guest-1":"Ann"}""";
        var r = await Add(RecordingState.AwaitingSpeakers, ["Ann", "Eva"], map);
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsJsonAsync($"/api/recordings/{r.Id}/speakers", new { names = new Dictionary<string, string?> { ["Guest-1"] = "Ann", ["Guest-2"] = null } })).StatusCode);
        Assert.Equal(map, await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json")));
        recordings.Items[r.Id] = recordings.Items[r.Id] with { State = RecordingState.AwaitingSpeakers };
        await client.PostAsJsonAsync($"/api/recordings/{r.Id}/speakers", new { names = new Dictionary<string, string?> { ["Guest-1"] = "Ann", ["Guest-2"] = "Eva" } });
        Assert.Contains("Eva", await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json")));
    }

    [Fact]
    public async Task A_removed_attendee_shows_as_no_name_in_the_carousel()
    {
        var r = await Add(RecordingState.AwaitingSpeakers, ["Eva"], """{"Guest-1":"Ann"}""");
        var json = await (await SignedIn()).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/speakers");
        Assert.Equal(JsonValueKind.Null, json.GetProperty("labels")[0].GetProperty("saved").ValueKind);
    }

    [Fact]
    public async Task Another_tenant_gets_404_and_no_start()
    {
        var r = await Add(attendees: ["Ann"]);
        var other = await SignedIn("2");
        Assert.Equal(HttpStatusCode.NotFound, (await other.PostAsync($"/api/recordings/{r.Id}/speakers/start", null)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.PatchAsJsonAsync($"/api/recordings/{r.Id}", new { attendees = new[] { "Zed" } })).StatusCode);
        Assert.Equal(RecordingState.Done, State(r));
        Assert.Empty(recordings.Retried);
    }

    [Fact]
    public async Task The_dialog_count_covers_only_selected_Done_recordings_with_a_label_without_a_name()
    {
        var unknown = await Add(attendees: ["Ann"]);
        var named = await Add(attendees: ["Ann", "Bob", "Cy"], map: """{"Guest-1":"Ann","Guest-2":"Bob","Guest-3":"Cy"}""");
        var busy = await Add(RecordingState.Writing);
        var client = await SignedIn();
        var res = await client.PostAsJsonAsync("/api/recordings/speakers-unknown", new { ids = new[] { unknown.Id, named.Id, busy.Id } });
        Assert.Equal(1, (await res.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("count").GetInt32());
        res = await client.PostAsJsonAsync("/api/recordings/speakers-unknown", new { ids = new[] { named.Id } });
        Assert.Equal(0, (await res.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("count").GetInt32());
    }

    [Theory]
    [InlineData(null)] // "Not an attendee"
    [InlineData("Eva")]
    public async Task A_label_of_a_replaced_attendee_is_a_change_when_the_owner_saves_it(string? chosen)
    {
        var r = await Add(RecordingState.AwaitingSpeakers, ["Eva"], """{"Guest-1":"Ann"}""");
        var res = await (await SignedIn()).PostAsJsonAsync($"/api/recordings/{r.Id}/speakers", new { names = new Dictionary<string, string?> { ["Guest-1"] = chosen } });
        Assert.Equal(HttpStatusCode.Accepted, res.StatusCode);
        var file = await File.ReadAllTextAsync(store.LocalPath(r.Tenant, r.Id, "speakers.json"));
        Assert.DoesNotContain("Ann", file);
        Assert.Equal(chosen is null ? """{"Guest-1":null}""" : """{"Guest-1":"Eva"}""", file);
    }
}
