using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Xunit.Abstractions;

namespace Tatl.Host.Tests;

public sealed class JoinApiTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly InMemoryRecordingJoins joins;
    private readonly WebApplicationFactory<Program> host;
    private readonly ITestOutputHelper output;

    private static readonly DateTimeOffset T0 = new(2026, 12, 1, 9, 0, 0, TimeSpan.Zero);

    public JoinApiTests(ITestOutputHelper output)
    {
        this.output = output;
        joins = new((tenant, id) => recordings.Items.TryGetValue(id, out var r) && r.Tenant == tenant);
        recordings.Deleted = joins.RecordingDeleted;
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.AddSingleton<IRecordingJoins>(joins);
            }));
    }

    public void Dispose()
    {
        host.Dispose();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    private IArtifactStore Store => host.Services.GetRequiredService<IArtifactStore>();

    private async Task<HttpClient> SignedIn(string userId = "1")
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    /// <summary>A recording with a WAV of <paramref name="wavBytes"/> bytes. A large one is a sparse file.</summary>
    private async Task<Recording> Seed(string title, int minute, long wavBytes = 44 + 32_000, RecordingState state = RecordingState.Done,
        string user = "1", string[]? attendees = null, string[]? tags = null)
    {
        var at = T0.AddMinutes(minute);
        var r = new Recording(Guid.NewGuid(), new TenantId("github", user), title + ".m4a", "audio/mp4", 3, at, at, title,
            attendees ?? [], tags ?? [], "nl-NL", state, null);
        recordings.Items[r.Id] = r;
        await Store.Write(r.Tenant, r.Id, ArtifactNames.Wav, new MemoryStream([.. System.Text.Encoding.UTF8.GetBytes(title)]), default);
        using var file = File.OpenWrite(Store.LocalPath(r.Tenant, r.Id, ArtifactNames.Wav));
        file.SetLength(wavBytes);
        return r;
    }

    private byte[] Bytes(Recording r, string name) => File.ReadAllBytes(Store.LocalPath(r.Tenant, r.Id, name));

    private static Task<HttpResponseMessage> Join(HttpClient client, params Guid[] ids) =>
        client.PostAsJsonAsync("/api/recordings/join", new { ids });

    private static async Task<List<JsonElement>> List(HttpClient client) =>
        [.. (await client.GetFromJsonAsync<JsonElement>("/api/recordings")).EnumerateArray()];

    private static async Task<Guid> Joined(HttpResponseMessage response)
    {
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid();
    }

    [Fact]
    public async Task Join_creates_a_queued_recording_with_copies_of_the_parts()
    {
        var second = await Seed("second", 10, 44 + 64_000, attendees: ["bob", "Cy"], tags: ["b"]);
        var first = await Seed("first", 0, attendees: ["Ann", "Bob"], tags: ["a"]);
        var client = await SignedIn();
        output.WriteLine("GET /api/recordings (before)\n" + await client.GetStringAsync("/api/recordings"));

        var response = await Join(client, second.Id, first.Id);
        output.WriteLine($"POST /api/recordings/join {JsonSerializer.Serialize(new { ids = new[] { second.Id, first.Id } })}\n{(int)response.StatusCode} {await response.Content.ReadAsStringAsync()}");
        var id = await Joined(response);
        output.WriteLine("GET /api/recordings (after)\n" + await client.GetStringAsync("/api/recordings"));

        var joined = recordings.Items[id];
        Assert.Equal(RecordingState.Queued, joined.State);
        Assert.Equal(("first", T0, "nl-NL", true), (joined.Title, joined.RecordedAt!.Value, joined.Locales, joined.DetailsConfirmed));
        Assert.Equal(["Ann", "Bob", "Cy"], joined.Attendees);
        Assert.Equal(["a", "b"], joined.Tags);
        var parts = await recordings.Parts(joined.Tenant, id, default);
        Assert.Equal(["original.wav", "original.2.wav"], parts.Select(p => ArtifactNames.Part(p.Number, p.FileName)));
        Assert.All(parts, p => Assert.True(p.Uploaded));
        Assert.Equal(Bytes(first, ArtifactNames.Wav), Bytes(joined, "original.wav"));
        Assert.Equal(Bytes(second, ArtifactNames.Wav), Bytes(joined, "original.2.wav"));
        Assert.Equal([new JoinPart(first.Id, 1, 0, 1000), new JoinPart(second.Id, 2, 1000, 2000)], JoinManifest.Parse(Bytes(joined, JoinManifest.Name)));
    }

    [Fact]
    public async Task List_hides_the_parts_and_the_views_show_the_relation()
    {
        var first = await Seed("first", 0);
        var second = await Seed("second", 10);
        var other = await Seed("other", 20);
        var client = await SignedIn();
        var id = await Joined(await Join(client, first.Id, second.Id));

        var rows = await List(client);
        Assert.Equal([other.Id, id], rows.Select(r => r.GetProperty("id").GetGuid()));
        Assert.False(rows[0].TryGetProperty("parts", out _));
        Assert.Equal(2, rows[1].GetProperty("parts").GetInt32());

        var view = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{id}");
        var parts = view.GetProperty("parts").EnumerateArray().ToList();
        Assert.Equal([first.Id, second.Id], parts.Select(p => p.GetProperty("id").GetGuid()));
        Assert.Equal("first", parts[0].GetProperty("title").GetString());
        Assert.Equal(T0, parts[0].GetProperty("recordedAt").GetDateTimeOffset());
        Assert.Equal("Done", parts[0].GetProperty("state").GetString());
        Assert.False(view.TryGetProperty("joinedInto", out _));

        var part = await client.GetFromJsonAsync<JsonElement>($"/api/recordings/{second.Id}");
        Assert.Equal(id, part.GetProperty("joinedInto").GetProperty("id").GetGuid());
        Assert.Equal("first", part.GetProperty("joinedInto").GetProperty("title").GetString());
        Assert.False(part.TryGetProperty("parts", out _));
    }

    [Fact]
    public async Task Delete_of_the_joined_recording_returns_the_parts_unchanged()
    {
        var first = await Seed("first", 0);
        var second = await Seed("second", 10);
        var client = await SignedIn();
        var id = await Joined(await Join(client, first.Id, second.Id));
        var before = Bytes(first, ArtifactNames.Wav);

        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).DeleteAsync($"/api/recordings/{id}")).StatusCode);
        Assert.Single(await List(client));
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/recordings/{id}")).StatusCode);

        Assert.Equal([second.Id, first.Id], (await List(client)).Select(r => r.GetProperty("id").GetGuid()));
        Assert.Equal(first, recordings.Items[first.Id]);
        Assert.Equal(before, Bytes(first, ArtifactNames.Wav));
        Assert.True(File.Exists(Store.LocalPath(second.Tenant, second.Id, ArtifactNames.Wav)));
    }

    [Fact]
    public async Task Delete_of_a_part_leaves_the_joined_recording_alone()
    {
        var first = await Seed("first", 0);
        var second = await Seed("second", 10);
        var client = await SignedIn();
        var id = await Joined(await Join(client, first.Id, second.Id));

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/recordings/{first.Id}")).StatusCode);

        Assert.Contains(id, recordings.Items.Keys);
        Assert.True(File.Exists(Store.LocalPath(first.Tenant, id, "original.wav")));
    }

    [Theory]
    [InlineData("one", "too-few")]
    [InlineData("twice", "too-few")]
    [InlineData("converting", "not-converted")]
    [InlineData("part", "nested")]
    [InlineData("joined", "nested")]
    [InlineData("long", "too-long")]
    public async Task Join_refuses_with_a_reason_and_creates_nothing(string scenario, string reason)
    {
        var a = await Seed("a", 0);
        var client = await SignedIn();
        Guid[] ids;
        if (scenario is "part" or "joined")
        {
            var b = await Seed("b", 1);
            var id = await Joined(await Join(client, a.Id, b.Id));
            ids = [scenario == "part" ? a.Id : id, (await Seed("c", 2)).Id];
            // A finished joined recording: converted, so only the nesting stops it.
            recordings.Items[id] = recordings.Items[id] with { State = RecordingState.Done };
            await Store.Write(a.Tenant, id, ArtifactNames.Wav, new MemoryStream(new byte[100]), default);
        }
        else if (scenario == "one") ids = [a.Id];
        else if (scenario == "twice") ids = [a.Id, a.Id];
        else if (scenario == "converting") ids = [a.Id, (await Seed("b", 1, state: RecordingState.Converting)).Id];
        else ids = [a.Id, (await Seed("b", 1, 44 + 32_000L * 3600 * 5)).Id]; // one second over 5 h together
        var count = recordings.Items.Count;

        var response = await Join(client, ids);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(reason, (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString());
        Assert.Equal(count, recordings.Items.Count);
    }

    [Fact]
    public async Task Join_of_another_tenants_recording_is_404()
    {
        var mine = await Seed("mine", 0);
        var theirs = await Seed("theirs", 1, user: "2");

        Assert.Equal(HttpStatusCode.NotFound, (await Join(await SignedIn(), mine.Id, theirs.Id)).StatusCode);

        Assert.Equal(2, recordings.Items.Count);
    }

    [Fact]
    public async Task Join_that_fails_leaves_no_recording_and_no_files()
    {
        var first = await Seed("first", 0);
        var second = await Seed("second", 10);
        recordings.FailNextAdd = true;
        var client = await SignedIn();

        await Assert.ThrowsAnyAsync<Exception>(async () => (await Join(client, first.Id, second.Id)).EnsureSuccessStatusCode());

        Assert.Equal(2, recordings.Items.Count);
        Assert.Equal(2, Directory.GetDirectories(Path.GetDirectoryName(Path.GetDirectoryName(Store.LocalPath(first.Tenant, first.Id, "x")))!).Length);
    }

    [Fact]
    public async Task Join_that_cannot_be_queued_is_discarded_and_the_parts_return()
    {
        var first = await Seed("first", 0);
        var second = await Seed("second", 10);
        recordings.FailNextQueue = true;
        var client = await SignedIn();

        await Assert.ThrowsAnyAsync<Exception>(async () => (await Join(client, first.Id, second.Id)).EnsureSuccessStatusCode());

        Assert.Equal([second.Id, first.Id], (await List(client)).Select(r => r.GetProperty("id").GetGuid()));
        Assert.Empty(await joins.AllParts(first.Tenant, default));
        Assert.Equal(2, Directory.GetDirectories(Path.GetDirectoryName(Path.GetDirectoryName(Store.LocalPath(first.Tenant, first.Id, "x")))!).Length);
    }

    [Theory]
    [InlineData("taken", HttpStatusCode.BadRequest)]
    [InlineData("deleted", HttpStatusCode.NotFound)]
    public async Task Join_that_loses_a_part_after_the_check_creates_nothing(string race, HttpStatusCode status)
    {
        var first = await Seed("first", 0);
        var second = await Seed("second", 10);
        var winner = await Seed("winner", 20);
        // Runs when the new recording is stored: after the check and the copies, before joins.Add.
        recordings.Added = async () =>
        {
            if (race == "taken") await joins.Add(first.Tenant, winner.Id, [first.Id], default);
            else await recordings.Delete(first.Tenant, first.Id, default);
        };
        var client = await SignedIn();
        var count = recordings.Items.Count - (race == "deleted" ? 1 : 0);

        var response = await Join(client, first.Id, second.Id);

        Assert.Equal(status, response.StatusCode);
        if (race == "taken") Assert.Equal("nested", (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString());
        Assert.Equal(count, recordings.Items.Count);
    }
}
