using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class RecordingsApiTests : IDisposable
{
    private readonly MemoryRecordings recordings = new();
    private readonly WebApplicationFactory<Program> host;

    public RecordingsApiTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .ConfigureServices(services => services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings))));

    public void Dispose() => host.Dispose();

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private Recording Add(string user, string title, DateTimeOffset recordedAt)
    {
        var r = new Recording(Guid.NewGuid(), new TenantId("github", user), "a.m4a", "audio/mp4", 1, recordedAt, recordedAt, title, [], [],
            "nl-NL,en-US", RecordingState.Uploaded, null);
        recordings.Items[r.Id] = r;
        return r;
    }

    private static readonly DateTimeOffset T0 = new(2026, 10, 1, 9, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task List_returns_only_the_callers_recordings_newest_first()
    {
        Add("1", "old", T0);
        Add("1", "new", T0.AddDays(1));
        Add("2", "theirs", T0.AddDays(2));
        var json = await (await SignedIn("1")).GetFromJsonAsync<JsonElement>("/api/recordings");
        Assert.Equal(["new", "old"], json.EnumerateArray().Select(e => e.GetProperty("title").GetString()));
    }

    [Fact]
    public async Task Delete_removes_the_recording_and_its_folder_for_the_owner_only()
    {
        var mine = Add("1", "mine", T0);
        var theirs = Add("2", "theirs", T0);
        var store = host.Services.GetRequiredService<IArtifactStore>();
        foreach (var r in new[] { mine, theirs }) await store.Write(r.Tenant, r.Id, "transcript.raw.txt", new MemoryStream("x"u8.ToArray()), default);
        var client = await SignedIn("1");

        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync($"/api/recordings/{theirs.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.DeleteAsync($"/api/recordings/{Guid.NewGuid()}")).StatusCode);
        Assert.True(Directory.Exists(Path.GetDirectoryName(store.LocalPath(theirs.Tenant, theirs.Id, "x"))));

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/recordings/{mine.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync($"/api/recordings/{mine.Id}")).StatusCode);
        Assert.False(Directory.Exists(Path.GetDirectoryName(store.LocalPath(mine.Tenant, mine.Id, "x"))));
    }

    [Fact]
    public async Task Delete_signed_out_is_401()
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.DeleteAsync($"/api/recordings/{Guid.NewGuid()}")).StatusCode);
    }

    [Fact]
    public async Task Detail_reports_which_transcripts_exist()
    {
        var r = Add("1", "t", T0);
        await host.Services.GetRequiredService<IArtifactStore>().Write(r.Tenant, r.Id, "transcript.raw.txt", new MemoryStream("x"u8.ToArray()), default);
        var json = await (await SignedIn("1")).GetFromJsonAsync<JsonElement>($"/api/recordings/{r.Id}");
        Assert.True(json.GetProperty("artifacts").GetProperty("raw").GetBoolean());
        Assert.False(json.GetProperty("artifacts").GetProperty("corrected").GetBoolean());
    }

    [Fact]
    public async Task Patch_valid_returns_200_and_get_shows_the_new_values()
    {
        var client = await SignedIn("1");
        var id = Add("1", "t", T0).Id;
        var response = await client.PatchAsJsonAsync($"/api/recordings/{id}", new
        {
            recordedAt = "2026-10-22T14:08:22+02:00", title = "Oplevering", attendees = new[] { "Jan", "Piet" }, tags = new[] { "vertimart" }, locales = "nl-NL",
        });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var json = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{id}");
        Assert.Equal("Oplevering", json.GetProperty("title").GetString());
        Assert.Equal(["Jan", "Piet"], json.GetProperty("attendees").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal(["vertimart"], json.GetProperty("tags").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal("nl-NL", json.GetProperty("locales").GetString());
        Assert.Equal(DateTimeOffset.Parse("2026-10-22T14:08:22+02:00"), json.GetProperty("recordedAt").GetDateTimeOffset());
    }

    [Fact]
    public async Task Patch_processed_marks_and_unmarks_a_done_recording_and_a_title_patch_keeps_the_mark()
    {
        var id = Add("1", "t", T0).Id;
        recordings.Items[id] = recordings.Items[id] with { State = RecordingState.Done };
        var client = await SignedIn("1");
        var marked = await (await client.PatchAsJsonAsync($"/api/recordings/{id}", new { processed = true })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.NotEqual(JsonValueKind.Null, marked.GetProperty("processedAt").ValueKind);
        await client.PatchAsJsonAsync($"/api/recordings/{id}", new { title = "new" });
        Assert.NotNull(recordings.Items[id].ProcessedAt);
        var cleared = await (await client.PatchAsJsonAsync($"/api/recordings/{id}", new { processed = false })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(JsonValueKind.Null, cleared.GetProperty("processedAt").ValueKind);
    }

    [Fact]
    public async Task Patch_processed_returns_409_when_not_done_and_404_for_another_tenant()
    {
        var id = Add("1", "t", T0).Id;
        recordings.Items[id] = recordings.Items[id] with { State = RecordingState.Writing };
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).PatchAsJsonAsync($"/api/recordings/{id}", new { processed = true, title = "x" })).StatusCode);
        Assert.Equal("t", recordings.Items[id].Title);
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).PatchAsJsonAsync($"/api/recordings/{id}", new { processed = true })).StatusCode);
    }

    [Fact]
    public async Task Patch_normalizes_locales_and_clears_recorded_at()
    {
        var client = await SignedIn("1");
        var id = Add("1", "t", T0).Id;
        Assert.Equal(HttpStatusCode.OK, (await client.PatchAsJsonAsync($"/api/recordings/{id}", new { locales = "nl-NL, en-US" })).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.PatchAsJsonAsync($"/api/recordings/{id}", new { clearRecordedAt = true })).StatusCode);
        var json = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{id}");
        Assert.Equal("nl-NL,en-US", json.GetProperty("locales").GetString());
        Assert.Equal(JsonValueKind.Null, json.GetProperty("recordedAt").ValueKind);
    }

    [Fact]
    public async Task Patch_invalid_returns_400_with_the_field_and_changes_nothing()
    {
        var client = await SignedIn("1");
        var id = Add("1", "keep", T0).Id;
        var bad = new object[]
        {
            new { title = "" }, new { locales = "nl" }, new { tags = Enumerable.Range(0, 21).Select(i => "t" + i).ToArray() },
        };
        foreach (var body in bad)
            Assert.Equal(HttpStatusCode.BadRequest, (await client.PatchAsJsonAsync($"/api/recordings/{id}", body)).StatusCode);
        var problem = await (await client.PatchAsJsonAsync($"/api/recordings/{id}", new { title = "" })).Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(problem.GetProperty("errors").TryGetProperty("title", out _));
        Assert.Equal("keep", recordings.Items[id].Title);
    }

    [Fact]
    public async Task Another_tenants_recording_is_404_for_get_and_patch()
    {
        var id = Add("1", "mine", T0).Id;
        var other = await SignedIn("2");
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync($"/api/recordings/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.PatchAsJsonAsync($"/api/recordings/{id}", new { title = "x" })).StatusCode);
        Assert.Equal("mine", recordings.Items[id].Title);
    }

    private void AddWith(string user, DateTimeOffset at, string[] attendees, string[] tags)
    {
        var r = new Recording(Guid.NewGuid(), new TenantId("github", user), "a.m4a", "audio/mp4", 1, at, null, "t", attendees, tags,
            "nl-NL", RecordingState.Uploaded, null);
        recordings.Items[r.Id] = r;
    }

    [Fact]
    public async Task Tags_are_counted_per_tenant_sorted_and_not_cached()
    {
        AddWith("1", T0, [], ["weekly"]);
        AddWith("1", T0.AddDays(1), [], ["weekly", "sales"]);
        AddWith("2", T0.AddDays(2), [], ["secret"]);
        var response = await (await SignedIn("1")).GetAsync("/api/tags");
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        var tags = (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("tags").EnumerateArray().ToList();
        Assert.Equal(["weekly", "sales"], tags.Select(t => t.GetProperty("value").GetString()));
        Assert.Equal(2, tags[0].GetProperty("count").GetInt32());
        Assert.Equal(T0.AddDays(1), tags[0].GetProperty("lastUsedAt").GetDateTimeOffset());
    }

    [Fact]
    public async Task Attendees_that_differ_in_case_merge_and_keep_the_most_used_spelling()
    {
        AddWith("1", T0, ["Ann"], []);
        AddWith("1", T0.AddDays(1), ["ann", "Bob"], []);
        AddWith("1", T0.AddDays(2), ["Ann"], []);
        var json = await (await SignedIn("1")).GetFromJsonAsync<JsonElement>("/api/attendees");
        var all = json.GetProperty("attendees").EnumerateArray().ToList();
        Assert.Equal(["Ann", "Bob"], all.Select(a => a.GetProperty("value").GetString()));
        Assert.Equal(3, all[0].GetProperty("count").GetInt32());
    }

    [Theory]
    [InlineData("/api/tags")]
    [InlineData("/api/attendees")]
    public async Task Suggestions_need_a_login(string url) =>
        Assert.Equal(HttpStatusCode.Unauthorized, (await host.CreateClient(new WebApplicationFactoryClientOptions { AllowAutoRedirect = false }).GetAsync(url)).StatusCode);
}
