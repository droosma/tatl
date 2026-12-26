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

namespace Tatl.Host.Tests;

public class RecordingTypeTests : IDisposable
{
    private static readonly TenantId Owner = new("github", "1");
    private readonly MemoryRecordings recordings = new();
    private readonly Dictionary<string, byte[]> files = [];
    private OutputType type = new(Guid.NewGuid(), Owner, "Meeting", "Write minutes.", DateTimeOffset.UtcNow);
    private readonly WebApplicationFactory<Program> host;

    private sealed class Types(RecordingTypeTests t) : IOutputTypeRepository
    {
        public Task<OutputType?> Get(TenantId tenant, Guid id, CancellationToken ct) => Task.FromResult<OutputType?>(t.type.Id == id && t.type.Tenant == tenant ? t.type : null);
        public Task<IReadOnlyList<OutputType>> List(TenantId tenant, CancellationToken ct) => throw new NotSupportedException();
        public Task<OutputType> EnsureSeeded(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null) => throw new NotSupportedException();
        public Task<OutputType> Add(TenantId tenant, string name, string instructions, CancellationToken ct, string? statusLine = null) => throw new NotSupportedException();
        public Task<OutputType?> Update(TenantId tenant, Guid id, string name, string instructions, CancellationToken ct, string? statusLine = null) => throw new NotSupportedException();
        public Task<DeleteResult> Delete(TenantId tenant, Guid id, CancellationToken ct) => throw new NotSupportedException();
    }

    private sealed class Steps : IStepStore, IStepSettingsStore
    {
        public readonly Dictionary<string, StepRecord> Records = [];
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Records.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Records[r.Step] = r; return Task.CompletedTask; }
        Task<IReadOnlyList<StepSetting>> IStepSettingsStore.List(TenantId t, CancellationToken ct) => Task.FromResult(PipelineStepCatalog.Defaults);
        Task<StepSetting> IStepSettingsStore.Get(TenantId t, string step, CancellationToken ct) => Task.FromResult(PipelineStepCatalog.Defaults.First(d => d.Step == step));
        Task IStepSettingsStore.Save(TenantId t, StepSetting s, CancellationToken ct) => throw new NotSupportedException();
    }

    private readonly Steps steps = new();

    private sealed class Store(Dictionary<string, byte[]> files) : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    public RecordingTypeTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<IArtifactStore>(new Store(files)));
                services.Replace(ServiceDescriptor.Singleton<IOutputTypeRepository>(new Types(this)));
                services.Replace(ServiceDescriptor.Singleton<IStepStore>(steps));
                services.Replace(ServiceDescriptor.Singleton<IStepSettingsStore>(steps));
            }));

    public void Dispose() => host.Dispose();

    private async Task<HttpClient> SignedIn()
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync("/.auth/login/github?userId=1");
        return client;
    }

    private Recording Add(RecordingState state, Guid? typeId = null)
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", state, null, TypeId: typeId);
        recordings.Items[r.Id] = r;
        return r;
    }

    private static StringContent Json(object body) => new(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json");

    [Fact]
    public async Task Patch_with_an_unknown_type_is_400()
    {
        var r = Add(RecordingState.AwaitingType);
        var response = await (await SignedIn()).PatchAsync($"/api/recordings/{r.Id}", Json(new { typeId = Guid.NewGuid() }));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains("unknown type", await response.Content.ReadAsStringAsync());
        Assert.Equal(RecordingState.AwaitingType, recordings.Items[r.Id].State);
    }

    [Theory]
    [InlineData("Drafting the memo", "Drafting the memo")]
    [InlineData(null, "Writing Memo")]
    [InlineData("", "Writing Memo")]
    public async Task View_of_a_Writing_recording_has_the_writing_line(string? line, string expected)
    {
        type = type with { Name = "Memo", StatusLine = line };
        var r = Add(RecordingState.Writing, type.Id);
        var view = await (await SignedIn()).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.Equal(expected, view.GetProperty("writingLine").GetString());
    }

    [Fact]
    public async Task Patch_with_a_type_queues_an_AwaitingType_recording()
    {
        var r = Add(RecordingState.AwaitingType);
        var response = await (await SignedIn()).PatchAsync($"/api/recordings/{r.Id}", Json(new { typeId = type.Id }));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal((RecordingState.Queued, type.Id), (recordings.Items[r.Id].State, recordings.Items[r.Id].TypeId));
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task Patch_with_a_type_leaves_a_Transcribing_recording_running()
    {
        var r = Add(RecordingState.Transcribing);
        await (await SignedIn()).PatchAsync($"/api/recordings/{r.Id}", Json(new { typeId = type.Id }));
        Assert.Equal(RecordingState.Transcribing, recordings.Items[r.Id].State);
        Assert.Empty(recordings.Retried);
    }

    [Fact]
    public async Task OutputOutdated_follows_the_type_text_and_retry_queues_it()
    {
        var r = Add(RecordingState.Done, type.Id);
        files["summary.md"] = [1];
        files["type.md"] = Encoding.UTF8.GetBytes(type.Instructions);
        var client = await SignedIn();
        var view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.False(view.GetProperty("outputOutdated").GetBoolean());
        Assert.Equal("Meeting", view.GetProperty("typeName").GetString());
        Assert.False(view.GetProperty("typeDeleted").GetBoolean());
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);

        type = type with { Instructions = "Write a haiku." };
        view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.True(view.GetProperty("outputOutdated").GetBoolean());
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
        Assert.Equal(RecordingState.Queued, recordings.Items[r.Id].State);
    }

    [Fact]
    public async Task A_deleted_type_has_no_name_and_does_not_outdate_the_summary()
    {
        var r = Add(RecordingState.Done, Guid.NewGuid());
        files["type.md"] = [1];
        var view = await (await SignedIn()).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.Equal(JsonValueKind.Null, view.GetProperty("typeName").ValueKind);
        Assert.True(view.GetProperty("typeDeleted").GetBoolean());
        Assert.False(view.GetProperty("outputOutdated").GetBoolean());
    }

    [Fact]
    public async Task Rename_keeps_a_finished_recording_current_but_a_patch_makes_it_outdated()
    {
        var r = Add(RecordingState.Done, type.Id);
        recordings.Items[r.Id] = r with { Attendees = ["piet"] };
        files["transcript.corrected.txt"] = "[Guest-1]: hi"u8.ToArray();
        files["transcript.named.txt"] = "[piet]: hi"u8.ToArray();
        var ctx = new StepContext(recordings.Items[r.Id], new Store(files), default);
        steps.Records["output"] = new StepRecord(r.Id, "output",
            Tatl.Pipeline.OutputStep.ComputeFingerprint("transcript.named.txt", files["transcript.named.txt"], "sonnet", type.Instructions), "x", DateTimeOffset.UtcNow);
        steps.Records["speakers"] = new StepRecord(r.Id, "speakers", await Tatl.Pipeline.SpeakersStep.ComputeFingerprint(ctx, steps), "x", DateTimeOffset.UtcNow);
        var client = await SignedIn();

        var response = await client.PostAsync("/api/attendees/rename", Json(new { from = "piet", to = " Piet " }));
        Assert.Equal("""{"changed":1}""", await response.Content.ReadAsStringAsync());
        Assert.Equal(["Piet"], recordings.Items[r.Id].Attendees);
        var view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.False(view.GetProperty("outputOutdated").GetBoolean());
        Assert.Equal(await Tatl.Pipeline.SpeakersStep.ComputeFingerprint(new StepContext(recordings.Items[r.Id], new Store(files), default), steps), steps.Records["speakers"].Fingerprint);

        // The same edit through PATCH of one recording keeps the old behavior: the Speakers fingerprint stays and the step reruns.
        await client.PatchAsync($"/api/recordings/{r.Id}", Json(new { attendees = new[] { "Pieter" } }));
        Assert.NotEqual(await Tatl.Pipeline.SpeakersStep.ComputeFingerprint(new StepContext(recordings.Items[r.Id], new Store(files), default), steps), steps.Records["speakers"].Fingerprint);
    }

    [Fact]
    public async Task Label_edits_validate_and_match_by_kind()
    {
        var r = Add(RecordingState.Done);
        recordings.Items[r.Id] = r with { Attendees = ["piet", "Ann"], Tags = ["x", "X"] };
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync("/api/attendees/rename", Json(new { from = "piet", to = " " }))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync("/api/tags/rename", Json(new { from = "x", to = new string('a', 51) }))).StatusCode);
        Assert.Equal("""{"changed":1}""", await (await client.PostAsync("/api/attendees/rename", Json(new { from = "PIET", to = "Piet" }))).Content.ReadAsStringAsync());
        Assert.Equal("""{"changed":1}""", await (await client.PostAsync("/api/tags/delete", Json(new { value = "x" }))).Content.ReadAsStringAsync());
        Assert.Equal(["Piet", "Ann"], recordings.Items[r.Id].Attendees);
        Assert.Equal(["X"], recordings.Items[r.Id].Tags);
    }

    [Fact]
    public async Task OutputOutdated_follows_the_transcript_chain_input()
    {
        var r = Add(RecordingState.Done, type.Id);
        recordings.Items[r.Id] = r with { Attendees = ["Ann"] };
        files["summary.md"] = [1];
        files["transcript.corrected.txt"] = "[Guest-1]: hi"u8.ToArray();
        steps.Records["output"] = new StepRecord(r.Id, "output",
            Tatl.Pipeline.OutputStep.ComputeFingerprint("transcript.corrected.txt", files["transcript.corrected.txt"], "sonnet", type.Instructions), "x", DateTimeOffset.UtcNow);
        var client = await SignedIn();
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());

        files["transcript.named.txt"] = "[Ann]: hi"u8.ToArray();
        Assert.True((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());

        // Attendees removed: the named file is stale and the chain falls back to the corrected one.
        recordings.Items[r.Id] = r with { Attendees = [] };
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());
    }

    [Fact]
    public async Task View_sets_namedTranscript_and_speakersDone()
    {
        var r = Add(RecordingState.Done, type.Id);
        var client = await SignedIn();
        var view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.False(view.GetProperty("namedTranscript").GetBoolean());
        Assert.False(view.GetProperty("speakersDone").GetBoolean());

        files["transcript.named.txt"] = [1];
        steps.Records["speakers"] = new StepRecord(r.Id, "speakers", "f", "x", DateTimeOffset.UtcNow);
        view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.True(view.GetProperty("namedTranscript").GetBoolean());
        Assert.True(view.GetProperty("speakersDone").GetBoolean());
    }

    private const string Raw = "[Guest-1]: helo\n[Guest-2]: ok\n[Guest-1]: bye\n";

    private Recording AddCorrected(RecordingState state)
    {
        var r = Add(state, type.Id);
        recordings.Items[r.Id] = r with { Attendees = ["Ann"] };
        files["transcript.raw.txt"] = Encoding.UTF8.GetBytes(Raw);
        files["transcript.corrections.json"] = Encoding.UTF8.GetBytes(
            """{"changes":[{"line":1,"before":"L0001: [Guest-1]: helo","after":"L0001: [Guest-1]: hello"}],"skipped":[]}""");
        files["transcript.corrected.txt"] = Encoding.UTF8.GetBytes("[Guest-1]: hello\n[Guest-2]: ok\n[Guest-1]: bye\n");
        files["speakers.json"] = Encoding.UTF8.GetBytes("""{"Guest-1":"Ann"}""");
        files["summary.md"] = [1];
        files["type.md"] = Encoding.UTF8.GetBytes(type.Instructions);
        var corrected = files["transcript.corrected.txt"];
        steps.Records["output"] = new StepRecord(r.Id, "output",
            Tatl.Pipeline.OutputStep.ComputeFingerprint("transcript.corrected.txt", corrected, "sonnet", type.Instructions), "x", DateTimeOffset.UtcNow);
        return r;
    }

    [Fact]
    public async Task Put_edit_rebuilds_corrected_and_named_and_outdates_the_output()
    {
        var r = AddCorrected(RecordingState.Done);
        var client = await SignedIn();
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"/api/recordings/{r.Id}/corrections/1", Json(new { after = "[Guest-1]: hallo" }))).StatusCode);
        Assert.Equal("[Guest-1]: hallo\n[Guest-2]: ok\n[Guest-1]: bye\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));
        Assert.Equal("[Ann]: hallo\n[Guest-2]: ok\n[Ann]: bye\n", Encoding.UTF8.GetString(files["transcript.named.txt"]));
        Assert.True((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());

        var row = (await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/corrections")).GetProperty("changes")[0];
        Assert.Equal("edited", row.GetProperty("edit").GetString());
        Assert.Equal("[Guest-1]: hallo", row.GetProperty("after").GetString());
        Assert.Equal("[Guest-1]: hello", row.GetProperty("claudeAfter").GetString());

        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);
    }

    [Fact]
    public async Task Put_revert_restores_the_raw_line_and_delete_brings_back_the_Claude_change()
    {
        var r = AddCorrected(RecordingState.Done);
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"/api/recordings/{r.Id}/corrections/1", Json(new { revert = true }))).StatusCode);
        Assert.StartsWith("[Guest-1]: helo\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));
        var row = (await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/corrections")).GetProperty("changes")[0];
        Assert.Equal("reverted", row.GetProperty("edit").GetString());

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/recordings/{r.Id}/corrections/1/edit")).StatusCode);
        Assert.StartsWith("[Guest-1]: hello\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));
    }

    [Fact]
    public async Task Put_edit_is_rejected_while_a_job_runs_for_an_unknown_line_and_for_bad_text()
    {
        var running = AddCorrected(RecordingState.Writing);
        var client = await SignedIn();
        Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsync($"/api/recordings/{running.Id}/corrections/1", Json(new { revert = true }))).StatusCode);
        Assert.False(files.ContainsKey("transcript.edits.json"));

        var r = AddCorrected(RecordingState.Done);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsync($"/api/recordings/{r.Id}/corrections/2", Json(new { revert = true }))).StatusCode);
        foreach (var body in new object[] { new { after = "a\nb" }, new { after = "" }, new { after = new string('x', 2001) }, new { }, new { after = "x", revert = true } })
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsync($"/api/recordings/{r.Id}/corrections/1", Json(body))).StatusCode);
        Assert.False(files.ContainsKey("transcript.edits.json"));
    }

    [Theory]
    [InlineData(RecordingState.Queued, false)]
    [InlineData(RecordingState.Finalizing, false)]
    [InlineData(RecordingState.Done, true)]
    [InlineData(RecordingState.AwaitingAnswers, true)]
    public async Task Get_corrections_says_if_the_recording_can_be_edited(RecordingState state, bool canEdit)
    {
        var r = AddCorrected(state);
        var client = await SignedIn();
        Assert.Equal(canEdit, (await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/corrections")).GetProperty("canEdit").GetBoolean());
    }

    private const string Draft = "# Notes\n\n## Transcript Quality Review\n\nHeard: helo\nLikely: hello\nLines: L0002\n\nHeard: byee\nLikely: bye\nLines: L0003\n";

    [Fact]
    public async Task Doubts_are_listed_edited_and_undone_on_their_lines()
    {
        var r = AddCorrected(RecordingState.Done);
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";
        Assert.Equal(0, (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("doubts").GetArrayLength());

        files["output.draft.md"] = Encoding.UTF8.GetBytes(Draft);
        var doubts = (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("doubts");
        Assert.Equal(2, doubts.GetArrayLength());
        Console.WriteLine(doubts.GetRawText());
        Assert.Equal("[Guest-2]: ok", doubts[0].GetProperty("lines")[0].GetProperty("before").GetString());

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/2", Json(new { after = "[Guest-2]: okay" }))).StatusCode);
        Assert.Contains("[Guest-2]: okay", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));
        Assert.True((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());
        var line = (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("doubts")[0].GetProperty("lines")[0];
        Assert.Equal("edited", line.GetProperty("edit").GetString());
        Assert.Equal("[Guest-2]: okay", line.GetProperty("after").GetString());

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsync($"{url}/3", Json(new { revert = true }))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsync($"{url}/9", Json(new { after = "x" }))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"{url}/2/edit")).StatusCode);
        Assert.Contains("[Guest-2]: ok\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));
        Assert.Null((await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("doubts")[0].GetProperty("lines")[0].GetProperty("edit").GetString());
    }

    [Fact]
    public async Task Doubt_edit_is_rejected_while_a_job_runs()
    {
        var r = AddCorrected(RecordingState.Writing);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(Draft);
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn()).PutAsync($"/api/recordings/{r.Id}/corrections/2", Json(new { after = "x" }))).StatusCode);
    }

    private const string TwoDoubts = "# Notes\n\n## Transcript Quality Review\n\nHeard: helo\nLikely: hello\nLines: L0001\n\nHeard: Guest\nLikely: guest\nLines: L0001\n\nHeard: ok\nLikely: okay\nLines: L0002\n";

    private static async Task<string[]> States(HttpClient client, string url) =>
        (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("doubts").EnumerateArray()
            .Select(d => d.GetProperty("lines")[0].GetProperty("state").GetString()!).ToArray();

    [Fact]
    public async Task Checked_alone_keeps_one_doubt_and_after_changes_the_other()
    {
        var r = AddCorrected(RecordingState.Done);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(TwoDoubts);
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";

        // The delete of a keep changes no words.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "helo" } }))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"{url}/1/edit")).StatusCode);
        Assert.Equal(["open", "open", "open"], await States(client, url));
        Assert.False(files.ContainsKey("transcript.named.txt"));
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "GUEST" } }))).StatusCode);
        Assert.Equal(["open", "kept", "open"], await States(client, url));
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { after = "[Guest-1]: hullo", @checked = new[] { "helo" } }))).StatusCode);
        Assert.Equal(["changed", "kept", "open"], await States(client, url));
        Assert.StartsWith("[Guest-1]: hullo\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));

        // A keep after a change leaves the new words.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/2", Json(new { @checked = new[] { "ok" } }))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "helo" } }))).StatusCode);
        Assert.Equal(["changed", "kept", "kept"], await States(client, url));
        Assert.StartsWith("[Guest-1]: hullo\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"{url}/1/edit")).StatusCode);
        Assert.Equal(["open", "open", "kept"], await States(client, url));
        Assert.Equal("[Guest-1]: hello\n[Guest-2]: ok\n[Guest-1]: bye\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));
    }

    [Fact]
    public async Task Empty_checked_with_after_answers_no_doubt_and_keeps_earlier_checks()
    {
        var r = AddCorrected(RecordingState.Done);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(TwoDoubts);
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { after = "[Guest-1]: helo there", @checked = Array.Empty<string>() }))).StatusCode);
        Assert.Equal(["open", "open", "open"], await States(client, url));

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "helo" } }))).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { after = "[Guest-1]: helo again", @checked = Array.Empty<string>() }))).StatusCode);
        Assert.Equal(["kept", "open", "open"], await States(client, url));

        // New words that answer it change it, also when they still hold the heard words.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { after = "[Guest-1]: helo again!", @checked = new[] { "helo" } }))).StatusCode);
        Assert.Equal(["changed", "open", "open"], await States(client, url));
    }

    private static async Task<bool?> CorrectionChanged(HttpClient client, string url) =>
        (await client.GetFromJsonAsync<JsonElement>(url)).GetProperty("changes")[0].GetProperty("changed") is { ValueKind: not JsonValueKind.Null } v
            ? v.GetBoolean() : null;

    [Fact]
    public async Task The_answer_is_stored_and_not_guessed_from_the_text()
    {
        var r = AddCorrected(RecordingState.Done);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(TwoDoubts);
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";
        async Task Put(object body) => Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(body))).StatusCode);

        // The same text keeps.
        await Put(new { after = "[Guest-1]: hello", @checked = new[] { "Guest" } });
        Assert.Equal(["open", "kept", "open"], await States(client, url));
        Assert.False(await CorrectionChanged(client, url));

        // New words that still hold the heard words are a change, and the other error stays open.
        await Put(new { revert = true });
        await Put(new { after = "[Guest-1]: helo Ann", @checked = new[] { "helo" } });
        Assert.Equal(["changed", "kept", "open"], await States(client, url));
        Assert.False(await CorrectionChanged(client, url));
        await Put(new { @checked = new[] { "helo" } });
        Assert.Equal(["changed", "kept", "open"], await States(client, url));

        await Put(new { after = "[Guest-1]: hi Ann", @checked = Array.Empty<string>() });
        Assert.True(await CorrectionChanged(client, url));
        await Put(new { after = "[Guest-1]: hi Ann!", @checked = new[] { "Guest" } });
        Assert.True(await CorrectionChanged(client, url));

        await Put(new { after = "[Guest-1]: helo Ann", @checked = Array.Empty<string>(), putBack = true });
        Assert.False(await CorrectionChanged(client, url));
        Assert.Equal(["changed", "changed", "open"], await States(client, url));
        Assert.StartsWith("[Guest-1]: helo Ann\n", Encoding.UTF8.GetString(files["transcript.corrected.txt"]));

        await Put(new { after = "[Guest-1]: hi", @checked = Array.Empty<string>() });
        await Put(new { revert = true });
        Assert.Equal(["kept", "kept", "open"], await States(client, url));
        Assert.False(await CorrectionChanged(client, url));

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "helo" }, putBack = true }))).StatusCode);
    }

    [Fact]
    public async Task An_edit_from_before_the_stored_answers_is_read_from_its_text()
    {
        var r = AddCorrected(RecordingState.Done);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(TwoDoubts);
        files["transcript.edits.json"] = Encoding.UTF8.GetBytes(
            "{\"rawSha256\":\"" + Tatl.Pipeline.CorrectedText.RawHash(Raw)
            + "\",\"edits\":{\"1\":{\"after\":\"[Guest-1]: hi\",\"revert\":false,\"checked\":[\"helo\",\"Guest\"]}}}");
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";

        Assert.Equal(["changed", "kept", "open"], await States(client, url));
        Assert.Null(await CorrectionChanged(client, url));

        // A keep leaves it an old edit.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "Guest" } }))).StatusCode);
        Assert.Null(await CorrectionChanged(client, url));

        // New words record the answers, also the ones that the old text shows.
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { after = "[Guest-1]: hi there", @checked = Array.Empty<string>() }))).StatusCode);
        Assert.Equal(["changed", "kept", "open"], await States(client, url));
        Assert.True(await CorrectionChanged(client, url));
    }

    [Fact]
    public async Task Checks_of_an_earlier_draft_make_room_at_the_limit()
    {
        var r = AddCorrected(RecordingState.Done);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(TwoDoubts);
        // 20 checks is the limit for one line.
        files["transcript.edits.json"] = JsonSerializer.SerializeToUtf8Bytes(new Tatl.Pipeline.EditsFile(
            Tatl.Pipeline.CorrectedText.RawHash(Raw),
            new Dictionary<int, Tatl.Pipeline.CorrectionEdit> { [1] = new(null, false, [.. Enumerable.Range(1, 20).Select(i => $"old{i}")]) }),
            new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";

        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsync($"{url}/1", Json(new { @checked = new[] { "helo" } }))).StatusCode);
        Assert.Equal(["kept", "open", "open"], await States(client, url));
    }

    [Fact]
    public async Task Checked_is_rejected_for_bad_input_another_tenant_and_a_running_job()
    {
        var r = AddCorrected(RecordingState.Done);
        files["output.draft.md"] = Encoding.UTF8.GetBytes(TwoDoubts);
        var client = await SignedIn();
        var url = $"/api/recordings/{r.Id}/corrections";
        foreach (var body in new object[]
        {
            new { @checked = new[] { "ok" } }, new { @checked = Array.Empty<string>() }, new { @checked = new string?[] { null } },
            new { @checked = Enumerable.Repeat("helo", 21) }, new { @checked = new[] { new string('x', 201) } },
            new { revert = true, @checked = new[] { "helo" } },
        })
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsync($"{url}/1", Json(body))).StatusCode);

        var foreign = AddCorrected(RecordingState.Done);
        recordings.Items[foreign.Id] = recordings.Items[foreign.Id] with { Tenant = new TenantId("github", "999") };
        Assert.Equal(HttpStatusCode.NotFound, (await client.PutAsync($"/api/recordings/{foreign.Id}/corrections/1", Json(new { @checked = new[] { "helo" } }))).StatusCode);

        var running = AddCorrected(RecordingState.Writing);
        Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsync($"/api/recordings/{running.Id}/corrections/1", Json(new { @checked = new[] { "helo" } }))).StatusCode);
        Assert.False(files.ContainsKey("transcript.edits.json"));
    }

    [Fact]
    public async Task Legacy_draft_gives_doubts_without_lines()
    {
        var r = AddCorrected(RecordingState.Done);
        files["summary.draft.md"] = Encoding.UTF8.GetBytes("## Transcript Quality Review\n\n1. helo\n");
        var d = (await (await SignedIn()).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}/corrections")).GetProperty("doubts");
        Assert.Equal(1, d.GetArrayLength());
        Assert.Equal(0, d[0].GetProperty("lines").GetArrayLength());
    }

    private const string PairsJson = "{\"DraftSha256\":\"h\",\"Items\":[],\"Pairs\":[{\"Question\":\"Who owns X?\",\"Answer\":\"Anna\"}]}";

    [Fact]
    public async Task An_output_made_with_pairs_is_current_and_a_new_named_transcript_outdates_it()
    {
        var r = Add(RecordingState.Done, type.Id);
        files["summary.md"] = [1];
        files["transcript.corrected.txt"] = "[Guest-1]: hi"u8.ToArray();
        files["answers.json"] = Encoding.UTF8.GetBytes(PairsJson);
        var key = Tatl.Pipeline.AnswerPairs.Hash(await Tatl.Pipeline.AnswerPairs.Read(new StepContext(r, new Store(files), default)));
        var fp = Tatl.Pipeline.OutputStep.ComputeFingerprint("transcript.corrected.txt", files["transcript.corrected.txt"], "sonnet", type.Instructions, key);
        files["output.state.json"] = JsonSerializer.SerializeToUtf8Bytes(new Tatl.Pipeline.OutputState(fp, [], null, null, key));
        steps.Records["output"] = new StepRecord(r.Id, "output", fp, "x", DateTimeOffset.UtcNow);
        var client = await SignedIn();
        Assert.False((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{r.Id}/retry", null)).StatusCode);

        recordings.Items[r.Id] = r with { Attendees = ["Ann"] };
        files["transcript.named.txt"] = "[Ann]: hi"u8.ToArray();
        Assert.True((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());
    }

    [Fact]
    public async Task A_finished_recording_with_an_old_answers_file_and_a_state_without_a_key_is_current()
    {
        var r = Add(RecordingState.Done, type.Id);
        files["summary.md"] = [1];
        files["transcript.corrected.txt"] = "[Guest-1]: hi"u8.ToArray();
        files["answers.json"] = "{\"DraftSha256\":\"h\",\"Items\":[{\"Question\":\"Q?\",\"Answer\":\"A\"}]}"u8.ToArray();
        var fp = Tatl.Pipeline.OutputStep.ComputeFingerprint("transcript.corrected.txt", files["transcript.corrected.txt"], "sonnet", type.Instructions);
        files["output.state.json"] = JsonSerializer.SerializeToUtf8Bytes(new Tatl.Pipeline.OutputState(fp, [], null, null));
        steps.Records["output"] = new StepRecord(r.Id, "output", fp, "x", DateTimeOffset.UtcNow);
        Assert.False((await (await SignedIn()).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}")).GetProperty("outputOutdated").GetBoolean());
    }
}
