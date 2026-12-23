using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.TestSupport;
using Tatl.Pipeline;

namespace Tatl.Host.Tests;

[Collection("UsageMetrics")]
public class QuestionsApiTests : IDisposable
{
    private const string Draft = "# Summary\n\nText.\n\n## Clarification Questions\n\n1. [MATERIAL] Who owns X (L0002)?\n2. [MATERIAL] Is Y approved?\n";
    private const string Transcript = "one\ntwo\nthree\nfour\n";
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly WebApplicationFactory<Program> host;
    private readonly Tatl.Adapters.DiskArtifactStore store;

    public QuestionsApiTests()
    {
        store = new Tatl.Adapters.DiskArtifactStore(root);
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services => services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings))));
    }

    public void Dispose()
    {
        host.Dispose();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private async Task<Recording> Add(RecordingState state, params (string Name, string Content)[] files)
    {
        var tenant = new TenantId("github", "1");
        var r = new Recording(Guid.NewGuid(), tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Weekly sync", [], [], "", state, null);
        recordings.Items[r.Id] = r;
        foreach (var (name, content) in files) await store.Write(tenant, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(content)), default);
        return r;
    }

    private Task<Recording> Awaiting() => Add(RecordingState.AwaitingAnswers, ("summary.draft.md", Draft), ("transcript.corrected.txt", Transcript));

    private static StringContent Json(params string?[] answers) =>
        new(JsonSerializer.Serialize(new { answers }), Encoding.UTF8, "application/json");

    private string AnswersPath(Recording r) => store.LocalPath(r.Tenant, r.Id, "answers.json");

    [Theory]
    [InlineData("Yes", "weet ik niet", "", 1, 1, 1, 0)]
    [InlineData("", " ", null, 0, 0, 3, 1)]
    public async Task Answers_post_counts_answered_unknown_and_skipped(string a, string b, string? c, int answered, int unknown, int skipped, int skipAll)
    {
        const string draft = "# S\n\n## Clarification Questions\n\n1. [MATERIAL] Q1?\n2. [TERM] Q2?\n3. [IDENTITY] Q3?\n";
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", draft), ("transcript.corrected.txt", Transcript));
        using var metrics = new MetricCapture();
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/answers", Json(a, b, c))).StatusCode);
        Assert.Equal(answered, metrics.Sum("tatl.questions.answered", "result", "answered"));
        Assert.Equal(unknown, metrics.Sum("tatl.questions.answered", "result", "unknown"));
        Assert.Equal(skipped, metrics.Sum("tatl.questions.answered", "result", "skipped"));
        Assert.Equal(skipAll, metrics.Of("tatl.questions.skip_all").Count);
    }

    [Fact]
    public async Task Get_questions_returns_marked_questions_with_context()
    {
        var r = await Awaiting();
        var response = await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/questions");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var questions = (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions");
        Assert.Equal(2, questions.GetArrayLength());
        var context = questions[0].GetProperty("context");
        Assert.Equal([1, 2, 3], context.EnumerateArray().Select(c => c.GetProperty("line").GetInt32()));
        Assert.Equal(0, questions[1].GetProperty("context").GetArrayLength());
    }

    [Fact]
    public async Task Get_questions_returns_the_parts_of_a_structured_draft()
    {
        const string draft = "# S\n\n## Clarification Questions\n[MATERIAL]\nChanges: owner\nQuestion: Who sends it?\nWhy: Two people claim it.\nLines: L0003\n";
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", draft), ("transcript.corrected.txt", Transcript));
        var q = (await (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions")[0];
        Assert.Equal("Who sends it?", q.GetProperty("text").GetString());
        Assert.Equal("Two people claim it.", q.GetProperty("why").GetString());
        Assert.Equal("material", q.GetProperty("kind").GetString());
        Assert.Equal("owner", q.GetProperty("changes").GetString());
        Assert.Equal([3], q.GetProperty("lines").EnumerateArray().Select(l => l.GetInt32()));
        Assert.Equal([2, 3, 4], q.GetProperty("context").EnumerateArray().Select(c => c.GetProperty("line").GetInt32()));
    }

    [Fact]
    public async Task Get_questions_returns_options()
    {
        const string draft = "# S\n\n## Clarification Questions\n[TERM]\nQuestion: Is it Northfold or Norvold?\nWhy: Spelled both ways.\nLines: L0003\nOptions: Northfold | Norvold\n";
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", draft), ("transcript.corrected.txt", Transcript));
        var q = (await (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions")[0];
        Assert.Equal(["Northfold", "Norvold"], q.GetProperty("options").EnumerateArray().Select(o => o.GetString()));
    }

    [Fact]
    public async Task Get_questions_of_an_old_draft_has_the_item_as_text_and_no_why()
    {
        var r = await Awaiting();
        var q = (await (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions")[0];
        Assert.Equal(0, q.GetProperty("options").GetArrayLength());
        Assert.Equal("Who owns X (L0002)?", q.GetProperty("text").GetString());
        Assert.Equal(JsonValueKind.Null, q.GetProperty("why").ValueKind);
    }

    [Fact]
    public async Task Get_questions_splits_a_legacy_why_this_matters_item()
    {
        const string draft = "# S\n\n## Clarification Questions\n\n1. [MATERIAL] Who sends it (L0003)? **Why this matters**: owner is unknown.\n";
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", draft), ("transcript.corrected.txt", Transcript));
        var q = (await (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions")[0];
        Assert.Equal("Who sends it?", q.GetProperty("text").GetString());
        Assert.Equal("owner is unknown.", q.GetProperty("why").GetString());
    }

    [Fact]
    public async Task Another_heading_and_marker_form_works_from_get_to_post()
    {
        const string draft = "# S\n\n**11. Clarification Questions**\n\n- **[TERM]**\nQuestion: Is it A or B?\nWhy: Both.\nLines: L0003\n";
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", draft), ("transcript.corrected.txt", Transcript));
        var client = await SignedIn("1");
        var questions = (await (await client.GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions");
        Assert.Equal("Is it A or B?", Assert.Single(questions.EnumerateArray()).GetProperty("text").GetString());
        var post = await client.PostAsync($"/api/recordings/{r.Id}/answers", Json("A"));
        Assert.Equal(HttpStatusCode.Accepted, post.StatusCode);
    }

    [Theory]
    [InlineData("transcript.raw.txt")]
    [InlineData("transcript.named.txt")]
    public async Task Questions_and_answers_use_the_latest_transcript_when_Correct_is_off(string transcriptName)
    {
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", Draft), (transcriptName, Transcript));
        var client = await SignedIn("1");
        var get = await client.GetAsync($"/api/recordings/{r.Id}/questions");
        Assert.Equal(HttpStatusCode.OK, get.StatusCode);
        var questions = (await get.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("questions");
        Assert.Equal(3, questions[0].GetProperty("context").GetArrayLength());
        var post = await client.PostAsync($"/api/recordings/{r.Id}/answers", Json("Yes, approved", "weet ik niet"));
        Assert.Equal(HttpStatusCode.Accepted, post.StatusCode);
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task Get_questions_in_Done_is_409()
    {
        var r = await Add(RecordingState.Done);
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).GetAsync($"/api/recordings/{r.Id}/questions")).StatusCode);
    }

    [Fact]
    public async Task Another_tenants_recording_is_404()
    {
        var r = await Awaiting();
        var client = await SignedIn("2");
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/recordings/{r.Id}/questions")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.PostAsync($"/api/recordings/{r.Id}/answers", Json("a", "b"))).StatusCode);
    }

    [Fact]
    public async Task Another_tenants_answers_post_writes_no_file_and_queues_nothing()
    {
        var r = await Awaiting();
        await (await SignedIn("2")).PostAsync($"/api/recordings/{r.Id}/answers", Json("a", "b"));
        Assert.False(File.Exists(AnswersPath(r)));
        Assert.Equal(RecordingState.AwaitingAnswers, recordings.Items[r.Id].State);
    }

    [Fact]
    public async Task Title_edit_in_AwaitingAnswers_keeps_the_state_and_the_questions()
    {
        var r = await Awaiting();
        var client = await SignedIn("1");
        var patch = await client.PatchAsync($"/api/recordings/{r.Id}", JsonContent.Create(new { title = "New title" }));
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        Assert.Equal(RecordingState.AwaitingAnswers, recordings.Items[r.Id].State);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync($"/api/recordings/{r.Id}/questions")).StatusCode);
    }

    [Fact]
    public async Task Post_answers_keeps_known_answers_and_queues()
    {
        var r = await Awaiting();
        var response = await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/answers", Json("Yes, approved", "weet ik niet"));
        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        var file = JsonDocument.Parse(await File.ReadAllTextAsync(AnswersPath(r))).RootElement;
        Assert.Equal(FinalizeStep.DraftHash(Encoding.UTF8.GetBytes(Draft)), file.GetProperty("DraftSha256").GetString());
        var item = Assert.Single(file.GetProperty("Items").EnumerateArray());
        Assert.Equal("Yes, approved", item.GetProperty("Answer").GetString());
        Assert.Equal("Who owns X (L0002)?\n     Transcript context:\n       L0001: one\n       L0002: two\n       L0003: three", item.GetProperty("Question").GetString());
        Assert.Equal([r.Id], recordings.Retried);
    }

    [Fact]
    public async Task Post_merges_with_the_earlier_pairs_and_the_questions_say_how_many_were_kept()
    {
        var old = "{\"DraftSha256\":\"other\",\"Items\":[{\"Question\":\"Old?\",\"Answer\":\"yes\"},{\"Question\":\"Who owns X?\",\"Answer\":\"Anna\"}]}";
        var r = await Add(RecordingState.AwaitingAnswers, ("summary.draft.md", Draft), ("transcript.corrected.txt", Transcript), ("answers.json", old));
        var client = await SignedIn("1");
        var kept = JsonDocument.Parse(await (await client.GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(0, kept.GetProperty("keptAnswers").GetInt32()); // the present draft was made without pairs
        await store.Write(r.Tenant, r.Id, "output.state.json", new MemoryStream("{\"Fingerprint\":\"f\",\"Ledgers\":[],\"Draft\":null,\"Audited\":null,\"PairsKey\":\"k\"}"u8.ToArray()), default);
        kept = JsonDocument.Parse(await (await client.GetAsync($"/api/recordings/{r.Id}/questions")).Content.ReadAsStringAsync()).RootElement;
        Assert.Equal(2, kept.GetProperty("keptAnswers").GetInt32());
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{r.Id}/answers", Json("Piet", "weet ik niet"))).StatusCode);
        var file = JsonDocument.Parse(await File.ReadAllTextAsync(AnswersPath(r))).RootElement;
        var pairs = file.GetProperty("Pairs").EnumerateArray().Select(p => (p.GetProperty("Question").GetString(), p.GetProperty("Answer").GetString())).ToList();
        Assert.Equal(("Old?", "yes"), pairs[0]);
        Assert.Contains(("Who owns X (L0002)?", "Piet"), pairs);
        Assert.Equal(3, pairs.Count);
        Assert.Equal("weet ik niet", pairs[^1].Item2);
        Assert.Equal(1, file.GetProperty("Items").GetArrayLength());
    }

    [Fact]
    public async Task Post_skip_all_writes_no_items()
    {
        var r = await Awaiting();
        Assert.Equal(HttpStatusCode.Accepted, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/answers", Json(null, ""))).StatusCode);
        Assert.Equal(0, JsonDocument.Parse(await File.ReadAllTextAsync(AnswersPath(r))).RootElement.GetProperty("Items").GetArrayLength());
    }

    [Fact]
    public async Task Post_with_wrong_count_is_400_and_writes_nothing()
    {
        var r = await Awaiting();
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/answers", Json("one"))).StatusCode);
        Assert.False(File.Exists(AnswersPath(r)));
        Assert.Empty(recordings.Retried);
    }

    [Fact]
    public async Task Post_with_too_long_answer_is_400()
    {
        var r = await Awaiting();
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/answers", Json(new string('a', 2001), "b"))).StatusCode);
    }

    [Fact]
    public async Task Post_in_Queued_is_409()
    {
        var r = await Add(RecordingState.Queued);
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/answers", Json())).StatusCode);
    }

    [Fact]
    public async Task Output_is_served_and_internal_files_are_404()
    {
        var r = await Add(RecordingState.Done, ("summary.md", "# S"), ("summary.draft.md", "d"), ("answers.json", "{}"), ("summarize.state.json", "{}"));
        var client = await SignedIn("1");
        var ok = await client.GetAsync($"/api/recordings/{r.Id}/artifacts/summary.md");
        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Equal("text/markdown; charset=utf-8", ok.Content.Headers.ContentType!.ToString());
        Assert.Equal("nosniff", ok.Headers.GetValues("X-Content-Type-Options").Single());
        foreach (var name in new[] { "summary.draft.md", "answers.json", "summarize.state.json" })
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/recordings/{r.Id}/artifacts/{name}")).StatusCode);
    }

    [Fact]
    public async Task Done_without_output_can_be_retried_and_with_output_cannot()
    {
        var without = await Add(RecordingState.Done);
        var client = await SignedIn("1");
        var detail = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{without.Id}");
        Assert.False(detail.GetProperty("artifacts").GetProperty("output").GetBoolean());
        Assert.Equal(HttpStatusCode.Accepted, (await client.PostAsync($"/api/recordings/{without.Id}/retry", null)).StatusCode);

        var with = await Add(RecordingState.Done, ("summary.md", "# S"));
        Assert.True((await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{with.Id}")).GetProperty("artifacts").GetProperty("output").GetBoolean());
        Assert.Equal(HttpStatusCode.Conflict, (await client.PostAsync($"/api/recordings/{with.Id}/retry", null)).StatusCode);
    }

    [Fact]
    public async Task Not_signed_in_is_401()
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync($"/api/recordings/{Guid.NewGuid()}/questions")).StatusCode);
    }
}
