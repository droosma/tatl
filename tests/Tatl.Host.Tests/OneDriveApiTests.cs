using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Time.Testing;
using Tatl.Adapters;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using Xunit.Abstractions;

namespace Tatl.Host.Tests;

public sealed class OneDriveApiTests : IDisposable
{
    private const string Settings = "/api/settings/onedrive";
    private const string Connect = "/api/settings/onedrive/connect";

    private sealed class Connections(TimeProvider time) : IOneDriveConnectionStore
    {
        private readonly ConcurrentDictionary<TenantId, (OneDriveConnection Connection, string Token)> rows = new();

        public Task Save(TenantId tenant, string account, string refreshToken, CancellationToken ct)
        {
            rows[tenant] = (new OneDriveConnection(tenant, account, time.GetUtcNow(), null), refreshToken);
            return Task.CompletedTask;
        }

        public Task<OneDriveConnection?> Get(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(rows.TryGetValue(tenant, out var r) ? r.Connection : null);

        public Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(rows.TryGetValue(tenant, out var r) ? r.Token : null);

        public Task<bool> ReplaceToken(OneDriveConnection connection, string refreshToken, CancellationToken ct)
        {
            rows[connection.Tenant] = (connection with { Trouble = null }, refreshToken);
            return Task.FromResult(true);
        }

        public Task<bool> MarkTrouble(OneDriveConnection connection, string reason, CancellationToken ct)
        {
            rows[connection.Tenant] = (connection with { Trouble = reason }, rows[connection.Tenant].Token);
            return Task.FromResult(true);
        }

        public Task<bool> SetFolder(OneDriveConnection connection, string folder, string? folderId, CancellationToken ct)
        {
            if (!rows.TryGetValue(connection.Tenant, out var r)) return Task.FromResult(false);
            rows[connection.Tenant] = (r.Connection with { Folder = folder, FolderId = folderId }, r.Token);
            return Task.FromResult(true);
        }

        public Task<bool> SetFolderId(OneDriveConnection connection, string folderId, CancellationToken ct)
        {
            if (!rows.TryGetValue(connection.Tenant, out var r) || r.Connection.Folder != connection.Folder) return Task.FromResult(false);
            rows[connection.Tenant] = (r.Connection with { FolderId = folderId }, r.Token);
            return Task.FromResult(true);
        }

        public Task Delete(TenantId tenant, CancellationToken ct)
        {
            rows.TryRemove(tenant, out _);
            return Task.CompletedTask;
        }
    }

    private sealed class Entries : IInboxEntries
    {
        public readonly ConcurrentDictionary<(TenantId, Guid), InboxEntry> Rows = new();
        public bool RecordingGone;

        /// <summary>The database takes the write that is sent, and then fails the store of the note.</summary>
        public bool FailStore;

        public Task<InboxEntry?> Get(TenantId tenant, Guid recordingId, CancellationToken ct) =>
            Task.FromResult(Rows.GetValueOrDefault((tenant, recordingId)));

        public Task<bool> Put(TenantId tenant, InboxEntry entry, CancellationToken ct)
        {
            if (RecordingGone) return Task.FromResult(false);
            if (FailStore && entry.Unconfirmed is null) throw new IOException("The database is gone.");
            Rows[(tenant, entry.RecordingId)] = entry;
            return Task.FromResult(true);
        }

        public Task Remove(TenantId tenant, Guid recordingId, CancellationToken ct)
        {
            Rows.TryRemove((tenant, recordingId), out _);
            return Task.CompletedTask;
        }
    }

    private sealed class Held(HttpMessageHandler inner) : DelegatingHandler(inner)
    {
        public Func<HttpRequestMessage, Task>? Before;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (Before is { } before) await before(request).WaitAsync(ct);
            return await base.SendAsync(request, ct);
        }
    }

    private readonly string root = Directory.CreateTempSubdirectory("tatl-onedrive-").FullName;
    private readonly FakeTimeProvider time = new(new DateTimeOffset(DateTimeOffset.UtcNow.Ticks / TimeSpan.TicksPerSecond * TimeSpan.TicksPerSecond, TimeSpan.Zero));
    private readonly FakeMicrosoft microsoft;
    private readonly Held held;
    private readonly Connections connections;
    private readonly Entries entries = new();
    private readonly MemoryRecordings recordings = new();
    private readonly TypesApiTests.MemoryTypes types = new();
    private readonly ITestOutputHelper output;
    private readonly List<WebApplicationFactory<Program>> hosts = [];
    private WebApplicationFactory<Program> host;

    public OneDriveApiTests(ITestOutputHelper output)
    {
        this.output = output;
        microsoft = new(time);
        held = new(microsoft);
        connections = new(time);
        host = Host();
    }

    private WebApplicationFactory<Program> Host(string clientId = "client-1", string allowedHosts = "tatl.example.com;localhost;127.0.0.1")
    {
        var made = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .UseSetting("OneDrive:ClientId", clientId)
            .UseSetting("AllowedHosts", allowedHosts)
            .ConfigureServices(s =>
            {
                s.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                s.Replace(ServiceDescriptor.Singleton<TimeProvider>(time));
                s.AddSingleton<IOutputTypeRepository>(types);
                s.AddSingleton<IOneDriveConnectionStore>(connections);
                s.AddSingleton<IInboxEntries>(entries);
                s.AddKeyedSingleton(OneDriveClientExtensions.HttpClientKey, (_, _) => new HttpClient(held, disposeHandler: false));
            }));
        hosts.Add(made);
        return made;
    }

    public void Dispose()
    {
        foreach (var made in hosts) made.Dispose();
        Directory.Delete(root, recursive: true);
    }

    private static TenantId Tenant(string user) => new("github", user);

    private HttpClient Anonymous() =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private async Task<HttpClient> SignedIn(string user = "1")
    {
        var client = Anonymous();
        await client.GetAsync($"/.auth/login/github?userId={user}");
        return client;
    }

    private async Task<(HttpStatusCode Status, JsonElement Json)> Send(HttpClient client, HttpMethod method, string path)
    {
        using var response = await client.SendAsync(new HttpRequestMessage(method, path));
        var body = await response.Content.ReadAsStringAsync();
        output.WriteLine($"{method} {path} -> {(int)response.StatusCode} {body}");
        foreach (var secret in microsoft.Secrets) Assert.DoesNotContain(secret, body);
        return (response.StatusCode, body.StartsWith('{') ? JsonDocument.Parse(body).RootElement : default);
    }

    private Task<(HttpStatusCode Status, JsonElement Json)> Get(HttpClient client, string path) => Send(client, HttpMethod.Get, path);
    private Task<(HttpStatusCode Status, JsonElement Json)> Post(HttpClient client, string path) => Send(client, HttpMethod.Post, path);
    private static string? Text(JsonElement json, string name) => json.GetProperty(name).GetString();
    private void Wait(int seconds = 5) => time.Advance(TimeSpan.FromSeconds(seconds));
    private int Polls => microsoft.Calls.Count(c => c.Body.Contains("device_code="));

    private async Task Connected(HttpClient client, string user = "1") =>
        await connections.Save(Tenant(user), "Piet Jansen", microsoft.NewRefreshToken(), default);

    private async Task<Recording> Add(string user = "1", RecordingState state = RecordingState.Done, string? text = "# Summary\n")
    {
        var r = new Recording(Guid.NewGuid(), Tenant(user), "a.m4a", "audio/mp4", 1, time.GetUtcNow(), time.GetUtcNow(), "Oplevering", ["Jan"], [], "nl-NL", state, null);
        recordings.Items[r.Id] = r;
        if (text is not null) await Write(r, FinalizeStep.OutputArtifact, text);
        return r;
    }

    private Task Write(Recording r, string name, string text) =>
        host.Services.GetRequiredService<IArtifactStore>().Write(r.Tenant, r.Id, name, new MemoryStream(Encoding.UTF8.GetBytes(text)), default);

    private static string Inbox(Recording r) => $"/api/recordings/{r.Id}/inbox";
    private async Task<JsonElement> View(HttpClient client, Recording r) => (await Get(client, $"/api/recordings/{r.Id}")).Json;

    [Fact]
    public async Task A_cancel_forgets_the_code_and_keeps_a_connection_that_needs_a_sign_in()
    {
        var client = await SignedIn();
        await Connected(client);
        Assert.True(await connections.MarkTrouble((await connections.Get(Tenant("1"), default))!, "signed-out", default));
        await Post(client, Connect);

        Assert.Equal(HttpStatusCode.NoContent, (await Send(client, HttpMethod.Delete, Connect)).Status);

        var settings = (await Get(client, Settings)).Json;
        Assert.True(settings.GetProperty("connected").GetBoolean());
        Assert.Equal("signed-out", Text(settings, "trouble"));
        Assert.Equal("too-late", Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal(0, Polls);
    }

    [Fact]
    public async Task A_whole_run_connects_saves_one_note_and_disconnects()
    {
        var client = await SignedIn();
        var recording = await Add();

        var before = (await Get(client, Settings)).Json;
        Assert.True(before.GetProperty("available").GetBoolean());
        Assert.False(before.GetProperty("connected").GetBoolean());

        microsoft.SignInError = "authorization_pending";
        var started = (await Post(client, Connect)).Json;
        Assert.Equal("waiting", Text(started, "state"));
        Assert.Equal("ABCD1234", Text(started, "code"));
        Assert.Equal("https://www.microsoft.com/link", Text(started, "address"));
        Assert.Equal(5, started.GetProperty("pause").GetInt32());
        Assert.Equal(time.GetUtcNow().AddSeconds(900), started.GetProperty("expiresAt").GetDateTimeOffset());

        Assert.Equal("waiting", Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal(0, Polls); // not before the pause of Microsoft
        Wait();
        Assert.Equal("ABCD1234", Text((await Get(client, Connect)).Json, "code"));
        Assert.Equal(1, Polls);

        microsoft.SignInError = null;
        Wait();
        Assert.Equal("done", Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal("done", Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal(2, Polls);

        var settings = (await Get(client, Settings)).Json;
        Assert.True(settings.GetProperty("connected").GetBoolean());
        Assert.Equal("Piet Jansen", Text(settings, "account"));
        Assert.Equal(time.GetUtcNow(), settings.GetProperty("date").GetDateTimeOffset());
        Assert.Equal(JsonValueKind.Null, settings.GetProperty("trouble").ValueKind);

        Assert.Equal(JsonValueKind.Null, (await View(client, recording)).GetProperty("inbox").ValueKind);
        var (status, saved) = await Post(client, Inbox(recording));
        Assert.Equal(HttpStatusCode.OK, status);
        var note = Assert.Single(microsoft.Files);
        Assert.Equal(note.Name, Text(saved, "name"));
        Assert.Equal(time.GetUtcNow(), saved.GetProperty("date").GetDateTimeOffset());
        Assert.Equal(JsonValueKind.Null, saved.GetProperty("earlier").ValueKind);
        var content = Encoding.UTF8.GetString(note.Content);
        Assert.Contains($"source: \"https://tatl.example.com/recording.html?id={recording.Id}\"", content);
        Assert.EndsWith("---\n# Summary\n", content);

        var inbox = (await View(client, recording)).GetProperty("inbox");
        Assert.Equal(note.Name, Text(inbox, "name"));
        Assert.False(inbox.GetProperty("changed").GetBoolean());

        Assert.Equal(HttpStatusCode.NoContent, (await Send(client, HttpMethod.Delete, Settings)).Status);
        Assert.False((await Get(client, Settings)).Json.GetProperty("connected").GetBoolean());
        Assert.Single(microsoft.Files);
        var (again, refusal) = await Post(client, Inbox(recording));
        Assert.Equal(HttpStatusCode.Conflict, again);
        Assert.Equal("not-connected", Text(refusal, "reason"));
    }

    [Fact]
    public async Task Two_connects_at_the_same_time_give_one_code()
    {
        var client = await SignedIn();
        var both = await Task.WhenAll(Post(client, Connect), Post(client, Connect));

        Assert.All(both, a => Assert.Equal("ABCD1234", Text(a.Json, "code")));
        Assert.Single(microsoft.Calls);
    }

    [Theory]
    [InlineData("authorization_declined", "refused")]
    [InlineData("expired_token", "too-late")]
    public async Task A_sign_in_that_ends_says_why_and_a_new_one_can_start(string error, string state)
    {
        var client = await SignedIn();
        await Post(client, Connect);
        microsoft.SignInError = error;
        Wait();

        Assert.Equal(state, Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal(state, Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal(1, Polls);
        Assert.Equal("waiting", Text((await Post(client, Connect)).Json, "state"));
    }

    [Fact]
    public async Task A_code_past_its_time_is_too_late_without_a_call_to_Microsoft()
    {
        var client = await SignedIn();
        await Post(client, Connect);
        Wait(900);

        Assert.Equal("too-late", Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal(0, Polls);
    }

    [Fact]
    public async Task A_permission_that_Microsoft_does_not_give_is_refused()
    {
        var client = await SignedIn();
        await Post(client, Connect);
        microsoft.Scope = "User.Read";
        Wait();

        Assert.Equal("refused", Text((await Get(client, Connect)).Json, "state"));
        Assert.False((await Get(client, Settings)).Json.GetProperty("connected").GetBoolean());
    }

    [Fact]
    public async Task Slow_down_makes_the_pause_longer()
    {
        var client = await SignedIn();
        await Post(client, Connect);
        microsoft.SignInError = "slow_down";
        Wait();

        Assert.Equal(10, (await Get(client, Connect)).Json.GetProperty("pause").GetInt32());
    }

    [Fact]
    public async Task Microsoft_out_of_reach_keeps_the_sign_in_waiting_and_says_so()
    {
        var client = await SignedIn();
        await Post(client, Connect);
        microsoft.Instead = _ => new HttpResponseMessage(HttpStatusCode.BadGateway);
        Wait();

        var answer = (await Get(client, Connect)).Json;
        Assert.Equal("waiting", Text(answer, "state"));
        Assert.Equal("out-of-reach", Text(answer, "trouble"));

        microsoft.Instead = null;
        Wait();
        Assert.Equal("done", Text((await Get(client, Connect)).Json, "state"));
    }

    [Fact]
    public async Task A_start_that_Microsoft_does_not_answer_gives_502_with_the_reason()
    {
        microsoft.Instead = _ => throw new HttpRequestException("no network");

        var (status, json) = await Post(await SignedIn(), Connect);

        Assert.Equal(HttpStatusCode.BadGateway, status);
        Assert.Equal("out-of-reach", Text(json, "reason"));
    }

    [Fact]
    public async Task A_restart_of_the_host_halfway_says_too_late()
    {
        await Post(await SignedIn(), Connect);
        host = Host();
        var client = await SignedIn();

        Assert.Equal("too-late", Text((await Get(client, Connect)).Json, "state"));
        Assert.Equal("waiting", Text((await Post(client, Connect)).Json, "state"));
    }

    [Fact]
    public async Task A_restart_after_the_sign_in_says_done()
    {
        var client = await SignedIn();
        await Connected(client);

        Assert.Equal("done", Text((await Get(client, Connect)).Json, "state"));
    }

    [Theory]
    [InlineData(RecordingState.Writing, "# Summary", "not-done")]
    [InlineData(RecordingState.Done, null, "no-text")]
    public async Task A_recording_without_a_finished_text_is_not_saved(RecordingState state, string? text, string reason)
    {
        var client = await SignedIn();
        await Connected(client);

        var (status, json) = await Post(client, Inbox(await Add(state: state, text: text)));

        Assert.Equal(HttpStatusCode.Conflict, status);
        Assert.Equal(reason, Text(json, "reason"));
        Assert.Empty(microsoft.Files);
    }

    [Fact]
    public async Task A_host_without_a_public_address_saves_nothing()
    {
        host = Host(allowedHosts: "*");
        var client = await SignedIn();
        await Connected(client);

        var (status, json) = await Post(client, Inbox(await Add()));

        Assert.Equal(HttpStatusCode.Conflict, status);
        Assert.Equal("no-address", Text(json, "reason"));
        Assert.Empty(microsoft.Files);
    }

    [Fact]
    public async Task A_second_save_without_a_change_keeps_one_note()
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();

        await Post(client, Inbox(recording));
        var (status, json) = await Post(client, Inbox(recording));

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(JsonValueKind.Null, json.GetProperty("earlier").ValueKind);
        Assert.Single(microsoft.Files);
    }

    [Fact]
    public async Task An_edit_shows_as_changed_and_a_new_save_replaces_the_note()
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();
        await Post(client, Inbox(recording));

        var version = (await View(client, recording)).GetProperty("outputVersion").GetString();
        var edit = await client.PutAsJsonAsync($"/api/recordings/{recording.Id}/output", new { text = "My own words\n", baseVersion = version });
        Assert.Equal(HttpStatusCode.NoContent, edit.StatusCode);
        Assert.True((await View(client, recording)).GetProperty("inbox").GetProperty("changed").GetBoolean());

        await Post(client, Inbox(recording));

        Assert.EndsWith("My own words\n", Encoding.UTF8.GetString(Assert.Single(microsoft.Files).Content));
        Assert.False((await View(client, recording)).GetProperty("inbox").GetProperty("changed").GetBoolean());
    }

    [Theory]
    [InlineData("changed", 2)]
    [InlineData("gone", 1)]
    public async Task The_answer_says_when_the_earlier_note_was_changed_or_gone(string earlier, int files)
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();
        await Post(client, Inbox(recording));
        if (earlier == "changed") microsoft.Edit(microsoft.Files[0].Id, "mine");
        else microsoft.Move(microsoft.Files[0].Id);

        var (status, json) = await Post(client, Inbox(recording));

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(earlier, Text(json, "earlier"));
        Assert.Equal(files, microsoft.Files.Count);
        Assert.Equal(microsoft.Files[^1].Name, Text(json, "name"));
    }

    [Fact]
    public async Task Two_presses_at_once_make_one_note()
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();
        var arrived = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        held.Before = async request =>
        {
            if (request.Method != HttpMethod.Put) return;
            arrived.TrySetResult();
            await release.Task;
        };

        var first = Post(client, Inbox(recording));
        await arrived.Task.WaitAsync(TimeSpan.FromSeconds(30));
        var second = Post(client, Inbox(recording));
        await Task.Delay(200);
        release.SetResult();

        Assert.All(await Task.WhenAll(first, second), a => Assert.Equal(HttpStatusCode.OK, a.Status));
        Assert.Single(microsoft.Files);
    }

    private Task Text(Recording r, string text) => Write(r, FinalizeStep.OutputArtifact, text);

    private static string Content(FakeMicrosoft.File file) => Encoding.UTF8.GetString(file.Content);

    private void LoseTheAnswerOfTheWrite(bool network = false) => microsoft.Lost = call =>
        call.Method != HttpMethod.Put ? null
        : network ? throw new HttpRequestException("The connection broke.")
        : new HttpResponseMessage(HttpStatusCode.InternalServerError);

    private async Task<(HttpClient Client, Recording Recording)> ReadyToLose(bool replaced)
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();
        if (replaced)
        {
            await Post(client, Inbox(recording));
            await Text(recording, "# Second text\n");
        }

        return (client, recording);
    }

    private async Task OneNote(HttpClient client, Recording recording, string text, string? earlier = null)
    {
        var (status, json) = await Post(client, Inbox(recording));

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(earlier, Text(json, "earlier"));
        var note = microsoft.Files.Single(f => f.Name == Text(json, "name"));
        Assert.EndsWith(text, Content(note));
        Assert.False((await View(client, recording)).GetProperty("inbox").GetProperty("changed").GetBoolean());
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, false)]
    [InlineData(true, false, false)]
    [InlineData(true, true, false)]
    [InlineData(false, false, true)]
    [InlineData(true, true, true)]
    public async Task A_lost_answer_of_a_write_leaves_one_note(bool replaced, bool changedText, bool network)
    {
        var (client, recording) = await ReadyToLose(replaced);
        LoseTheAnswerOfTheWrite(network);

        var (status, json) = await Post(client, Inbox(recording));

        Assert.Equal(HttpStatusCode.BadGateway, status);
        Assert.Equal("out-of-reach", Text(json, "reason"));
        Assert.Single(microsoft.Files);
        var inbox = (await View(client, recording)).GetProperty("inbox");
        Assert.Equal(replaced ? JsonValueKind.Object : JsonValueKind.Null, inbox.ValueKind);

        microsoft.Lost = null;
        if (changedText) await Text(recording, "# Third text\n");
        await OneNote(client, recording, changedText ? "# Third text\n" : replaced ? "# Second text\n" : "# Summary\n");
        Assert.Single(microsoft.Files);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Lost_answers_one_after_another_leave_one_note(bool replaced)
    {
        var (client, recording) = await ReadyToLose(replaced);
        LoseTheAnswerOfTheWrite();
        await Post(client, Inbox(recording));
        await Text(recording, "# Third text\n");
        await Post(client, Inbox(recording));
        microsoft.Lost = null;
        await Text(recording, "# Fourth text\n");

        await OneNote(client, recording, "# Fourth text\n");
        Assert.Single(microsoft.Files);
    }

    [Theory]
    [InlineData(false, false, false)]
    [InlineData(false, true, true)]
    [InlineData(true, false, true)]
    [InlineData(true, true, false)]
    public async Task A_stop_of_the_host_or_a_database_error_after_the_write_leaves_one_note(bool replaced, bool changedText, bool stop)
    {
        var (client, recording) = await ReadyToLose(replaced);
        entries.FailStore = true;

        Assert.Equal(HttpStatusCode.InternalServerError, (await Post(client, Inbox(recording))).Status);
        Assert.Single(microsoft.Files);

        entries.FailStore = false;
        if (stop)
        {
            host = Host();
            client = await SignedIn();
        }

        if (changedText) await Text(recording, "# Third text\n");
        await OneNote(client, recording, changedText ? "# Third text\n" : replaced ? "# Second text\n" : "# Summary\n");
        Assert.Single(microsoft.Files);
    }

    [Theory]
    [InlineData(false, null)]
    [InlineData(true, "changed")]
    public async Task A_note_that_the_person_changed_after_a_lost_answer_is_kept_and_gets_a_second_file(bool replaced, string? earlier)
    {
        var (client, recording) = await ReadyToLose(replaced);
        LoseTheAnswerOfTheWrite();
        await Post(client, Inbox(recording));
        microsoft.Lost = null;
        var id = Assert.Single(microsoft.Files).Id;
        microsoft.Edit(id, "mine");

        await OneNote(client, recording, replaced ? "# Second text\n" : "# Summary\n", earlier);

        Assert.Equal(2, microsoft.Files.Count);
        Assert.Equal("mine", Content(microsoft.Files.Single(f => f.Id == id)));
    }

    [Theory]
    [InlineData("changed", false)]
    [InlineData("changed", true)]
    [InlineData("gone", false)]
    [InlineData("gone", true)]
    public async Task A_lost_answer_of_the_new_note_after_a_changed_or_gone_one_still_says_why(string earlier, bool changedText)
    {
        var (client, recording) = await ReadyToLose(replaced: true);
        if (earlier == "changed") microsoft.Edit(microsoft.Files[0].Id, "mine");
        else microsoft.Move(microsoft.Files[0].Id);
        microsoft.Lost = call =>
            call.Method == HttpMethod.Put && call.IfMatch is null ? new HttpResponseMessage(HttpStatusCode.InternalServerError) : null;
        Assert.Equal(HttpStatusCode.BadGateway, (await Post(client, Inbox(recording))).Status);
        microsoft.Lost = null;
        var files = microsoft.Files.Count;
        Assert.Equal(earlier == "changed" ? 2 : 1, files);
        if (changedText) await Text(recording, "# Third text\n");

        await OneNote(client, recording, changedText ? "# Third text\n" : "# Second text\n", earlier);

        Assert.Equal(files, microsoft.Files.Count);
        if (earlier == "changed") Assert.Equal("mine", Content(microsoft.Files[0]));
    }

    [Fact]
    public async Task A_lost_note_is_found_under_its_number_and_after_a_change_of_the_title_and_the_folder()
    {
        var (client, recording) = await ReadyToLose(replaced: false);
        await Choose(client, new { folder = "Inbox" });
        var name = InboxNote.Name(recording, null);
        microsoft.Add(name, "a file of the person", "Inbox");
        LoseTheAnswerOfTheWrite();
        await Post(client, Inbox(recording));
        microsoft.Lost = null;
        recordings.Items[recording.Id] = recording with { Title = "Another title" };
        await Choose(client, new { folder = "Elsewhere" });

        await OneNote(client, recording, "# Summary\n");

        Assert.Equal(2, microsoft.Files.Count);
        Assert.Equal("a file of the person", Content(microsoft.Files[0]));
    }

    [Fact]
    public async Task A_write_that_never_arrived_gives_one_new_note()
    {
        var (client, recording) = await ReadyToLose(replaced: false);
        microsoft.Instead = call => call.Method == HttpMethod.Put ? throw new HttpRequestException("No route to host") : null;
        await Post(client, Inbox(recording));
        microsoft.Instead = null;

        await OneNote(client, recording, "# Summary\n");

        Assert.Single(microsoft.Files);
    }

    [Fact]
    public async Task A_new_version_of_the_same_text_is_not_a_change_of_the_person()
    {
        var (client, recording) = await ReadyToLose(replaced: false);
        await Post(client, Inbox(recording));
        microsoft.Edit(microsoft.Files[0].Id, Content(microsoft.Files[0]));

        await OneNote(client, recording, "# Summary\n");

        Assert.Single(microsoft.Files);
    }

    [Theory]
    [InlineData("item", 500, HttpStatusCode.BadGateway, "out-of-reach")]
    [InlineData("item", 429, HttpStatusCode.ServiceUnavailable, "busy")]
    [InlineData("item", 400, HttpStatusCode.BadGateway, "refused")]
    [InlineData("item", 200, HttpStatusCode.BadGateway, "out-of-reach")]
    [InlineData("item", 0, HttpStatusCode.BadGateway, "out-of-reach")]
    [InlineData("content", 500, HttpStatusCode.BadGateway, "out-of-reach")]
    [InlineData("content", 302, HttpStatusCode.BadGateway, "out-of-reach")]
    [InlineData("download", 500, HttpStatusCode.BadGateway, "out-of-reach")]
    [InlineData("download", 403, HttpStatusCode.BadGateway, "refused")]
    [InlineData("download", 0, HttpStatusCode.BadGateway, "out-of-reach")]
    public async Task A_lost_note_that_cannot_be_read_gives_the_reason_and_writes_nothing(string step, int answer, HttpStatusCode expected, string reason)
    {
        var (client, recording) = await ReadyToLose(replaced: false);
        LoseTheAnswerOfTheWrite();
        await Post(client, Inbox(recording));
        microsoft.Lost = null;
        var sent = entries.Rows.Values.Single();
        microsoft.Instead = call =>
        {
            var at = call.Address.Host == FakeMicrosoft.DownloadHost ? "download"
                : call.Address.AbsolutePath.EndsWith("/content") ? "content" : "item";
            if (call.Method != HttpMethod.Get || at != step) return null;
            return answer == 0
                ? throw new TaskCanceledException()
                : new HttpResponseMessage((HttpStatusCode)answer) { Content = new StringContent("{}") };
        };

        var (status, json) = await Post(client, Inbox(recording));

        Assert.Equal(expected, status);
        Assert.Equal(reason, Text(json, "reason"));
        Assert.Single(microsoft.Files);
        Assert.Equal(sent, entries.Rows.Values.Single());

        microsoft.Instead = null;
        await OneNote(client, recording, "# Summary\n");
        Assert.Single(microsoft.Files);
    }

    [Fact]
    public async Task A_text_address_that_is_not_https_is_not_followed()
    {
        var (client, recording) = await ReadyToLose(replaced: false);
        LoseTheAnswerOfTheWrite();
        await Post(client, Inbox(recording));
        microsoft.Lost = null;
        microsoft.Instead = call =>
        {
            if (!call.Address.AbsolutePath.EndsWith("/content") || call.Method != HttpMethod.Get) return null;
            var redirect = new HttpResponseMessage(HttpStatusCode.Found);
            redirect.Headers.Location = new Uri("http://content.example.com/note");
            return redirect;
        };

        Assert.Equal(HttpStatusCode.BadGateway, (await Post(client, Inbox(recording))).Status);
        Assert.DoesNotContain(microsoft.Calls, c => c.Address.Host == "content.example.com");
    }

    [Fact]
    public async Task A_recording_that_is_deleted_during_the_save_writes_no_note()
    {
        var (client, recording) = await ReadyToLose(replaced: false);
        entries.RecordingGone = true;

        Assert.Equal(HttpStatusCode.NotFound, (await Post(client, Inbox(recording))).Status);
        Assert.Empty(microsoft.Files);
    }

    [Fact]
    public async Task A_sign_in_that_Microsoft_ended_gives_409_and_shows_as_trouble()
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();
        microsoft.EndSignIns();

        for (var press = 0; press < 2; press++)
        {
            var (status, json) = await Post(client, Inbox(recording));
            Assert.Equal(HttpStatusCode.Conflict, status);
            Assert.Equal("signed-out", Text(json, "reason"));
        }

        var settings = (await Get(client, Settings)).Json;
        Assert.True(settings.GetProperty("connected").GetBoolean());
        Assert.Equal("signed-out", Text(settings, "trouble"));
        Assert.Equal("too-late", Text((await Get(client, Connect)).Json, "state"));
    }

    [Theory]
    [InlineData(HttpStatusCode.InsufficientStorage, HttpStatusCode.InsufficientStorage, "full")]
    [InlineData(HttpStatusCode.TooManyRequests, HttpStatusCode.ServiceUnavailable, "busy")]
    [InlineData(HttpStatusCode.BadRequest, HttpStatusCode.BadGateway, "refused")]
    [InlineData(HttpStatusCode.InternalServerError, HttpStatusCode.BadGateway, "out-of-reach")]
    public async Task A_write_that_OneDrive_does_not_take_gives_the_reason(HttpStatusCode microsoftStatus, HttpStatusCode expected, string reason)
    {
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();
        microsoft.Instead = call =>
        {
            if (call.Method != HttpMethod.Put) return null;
            var answer = FakeMicrosoft.Error(microsoftStatus, "no");
            if (microsoftStatus == HttpStatusCode.TooManyRequests) answer.Headers.RetryAfter = new(TimeSpan.FromSeconds(30));
            return answer;
        };

        using var response = await client.PostAsync(Inbox(recording), null);

        Assert.Equal(expected, response.StatusCode);
        Assert.Equal(reason, JsonDocument.Parse(await response.Content.ReadAsStringAsync()).RootElement.GetProperty("reason").GetString());
        Assert.Equal(reason == "busy" ? TimeSpan.FromSeconds(30) : null, response.Headers.RetryAfter?.Delta);
        Assert.DoesNotContain(entries.Rows.Values, e => e.Confirmed);
        Assert.Equal(JsonValueKind.Null, (await View(client, recording)).GetProperty("inbox").ValueKind);
    }

    [Fact]
    public async Task A_recording_that_is_deleted_during_the_save_gives_404()
    {
        var client = await SignedIn();
        await Connected(client);
        entries.RecordingGone = true;

        Assert.Equal(HttpStatusCode.NotFound, (await Post(client, Inbox(await Add()))).Status);
    }

    [Fact]
    public async Task Without_a_client_id_nothing_about_OneDrive_shows()
    {
        host = Host(clientId: "");
        var client = await SignedIn();
        await Connected(client);
        var recording = await Add();

        var settings = (await Get(client, Settings)).Json;
        Assert.False(settings.GetProperty("available").GetBoolean());
        Assert.False(settings.GetProperty("connected").GetBoolean());
        Assert.Equal(HttpStatusCode.NotFound, (await Send(client, HttpMethod.Delete, Settings)).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Choose(client, new { folder = "Inbox" })).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Post(client, Connect)).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Get(client, Connect)).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Send(client, HttpMethod.Delete, Connect)).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Post(client, Inbox(recording))).Status);
        Assert.False((await View(client, recording)).TryGetProperty("inbox", out _));
        Assert.Empty(microsoft.Calls);
    }

    [Fact]
    public async Task A_person_cannot_save_or_see_what_belongs_to_another_person()
    {
        var one = await SignedIn("1");
        var two = await SignedIn("2");
        await Connected(one);
        var recording = await Add("1");
        await Post(one, Inbox(recording));

        Assert.Equal(HttpStatusCode.NotFound, (await Post(two, Inbox(recording))).Status);
        Assert.Equal(HttpStatusCode.NotFound, (await Get(two, $"/api/recordings/{recording.Id}")).Status);
        Assert.False((await Get(two, Settings)).Json.GetProperty("connected").GetBoolean());
        Assert.Equal(HttpStatusCode.NoContent, (await Send(two, HttpMethod.Delete, Settings)).Status);
        Assert.True((await Get(one, Settings)).Json.GetProperty("connected").GetBoolean());

        await Post(one, Connect);
        Assert.Equal("too-late", Text((await Get(two, Connect)).Json, "state"));
    }

    private const string Folder = "/api/settings/onedrive/folder";

    private async Task<(HttpStatusCode Status, JsonElement Json)> Choose(HttpClient client, object body)
    {
        using var response = await client.PutAsJsonAsync(Folder, body);
        var text = await response.Content.ReadAsStringAsync();
        output.WriteLine($"PUT {Folder} {JsonSerializer.Serialize(body)} -> {(int)response.StatusCode} {text}");
        foreach (var secret in microsoft.Secrets) Assert.DoesNotContain(secret, text);
        return (response.StatusCode, text.StartsWith('{') ? JsonDocument.Parse(text).RootElement : default);
    }

    [Fact]
    public async Task A_chosen_folder_is_made_and_the_notes_go_there_also_after_Tatl_moved()
    {
        var client = await SignedIn();
        await Connected(client);

        var before = (await Get(client, Settings)).Json;
        Assert.Equal(("", "Apps/Tatl"), (Text(before, "folder"), Text(before, "place")));

        var (status, chosen) = await Choose(client, new { folder = " /Meetings/Inbox/ " });
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(("Meetings/Inbox", "Apps/Tatl/Meetings/Inbox"), (Text(chosen, "folder"), Text(chosen, "place")));
        Assert.Contains("Meetings/Inbox", microsoft.Folders);

        microsoft.AppFolder = "SecondBrain/Inbox";
        var (saved, _) = await Post(client, Inbox(await Add()));

        Assert.Equal(HttpStatusCode.OK, saved);
        Assert.Equal("Meetings/Inbox", Assert.Single(microsoft.Files).Folder);
        var after = (await Get(client, Settings)).Json;
        Assert.Equal(("Meetings/Inbox", "SecondBrain/Inbox/Meetings/Inbox"), (Text(after, "folder"), Text(after, "place")));
    }

    [Fact]
    public async Task A_chosen_folder_that_the_person_moved_shows_its_present_place_and_gets_the_notes()
    {
        var client = await SignedIn();
        await Connected(client);
        await Choose(client, new { folder = "Meetings/Inbox" });
        microsoft.MoveFolder("Meetings/Inbox", "Work/Inbox");

        var settings = (await Get(client, Settings)).Json;
        var (saved, _) = await Post(client, Inbox(await Add()));

        Assert.Equal(("Meetings/Inbox", "Apps/Tatl/Work/Inbox"), (Text(settings, "folder"), Text(settings, "place")));
        Assert.Equal(HttpStatusCode.OK, saved);
        Assert.Equal("Work/Inbox", Assert.Single(microsoft.Files).Folder);
        Assert.DoesNotContain("Meetings/Inbox", microsoft.Folders);
    }

    [Fact]
    public async Task A_save_again_after_a_change_of_the_folder_updates_the_note_where_it_is()
    {
        var client = await SignedIn();
        await Connected(client);
        await Choose(client, new { folder = "Old" });
        var recording = await Add();
        await Post(client, Inbox(recording));

        await Choose(client, new { folder = "New" });
        await Write(recording, FinalizeStep.OutputArtifact, "# Other\n");
        var (status, saved) = await Post(client, Inbox(recording));

        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal(JsonValueKind.Null, saved.GetProperty("earlier").ValueKind);
        var note = Assert.Single(microsoft.Files);
        Assert.Equal("Old", note.Folder);
        Assert.EndsWith("# Other\n", Encoding.UTF8.GetString(note.Content));
    }

    [Fact]
    public async Task A_folder_that_was_deleted_shows_no_place_and_the_next_save_makes_it_again()
    {
        var client = await SignedIn();
        await Connected(client);
        await Choose(client, new { folder = "Inbox" });
        await Post(client, Inbox(await Add()));
        microsoft.DeleteFolder("Inbox");

        var settings = (await Get(client, Settings)).Json;
        Assert.Equal(("Inbox", (string?)null), (Text(settings, "folder"), Text(settings, "place")));
        Assert.Empty(microsoft.Folders);

        Assert.Equal(HttpStatusCode.OK, (await Post(client, Inbox(await Add()))).Status);
        Assert.Equal("Inbox", Assert.Single(microsoft.Files).Folder);
    }

    [Theory]
    [InlineData("..", "dots")]
    [InlineData("\\", "character")]
    [InlineData("CON", "reserved")]
    [InlineData("a:b", "character")]
    [InlineData("Inbox.", "trailing-dot")]
    [InlineData("a/b/c/d/e", "too-deep")]
    public async Task A_refused_folder_name_gives_400_with_the_reason_and_changes_nothing(string folder, string reason)
    {
        var client = await SignedIn();
        await Connected(client);

        var (status, json) = await Choose(client, new { folder });

        Assert.Equal(HttpStatusCode.BadRequest, status);
        Assert.Equal(reason, Text(json, "reason"));
        Assert.Empty(microsoft.Calls);
        Assert.Equal("", (await connections.Get(Tenant("1"), default))!.Folder);
    }

    [Fact]
    public async Task A_body_without_a_folder_gives_400_and_keeps_the_folder()
    {
        var client = await SignedIn();
        await Connected(client);
        await Choose(client, new { folder = "Inbox" });

        var (status, json) = await Choose(client, new { });
        using var broken = await client.PutAsync(Folder, new StringContent("{", Encoding.UTF8, "application/json"));

        Assert.Equal((HttpStatusCode.BadRequest, "no-folder"), (status, Text(json, "reason")));
        Assert.Equal(HttpStatusCode.BadRequest, broken.StatusCode);
        Assert.Equal("Inbox", (await connections.Get(Tenant("1"), default))!.Folder);
    }

    [Theory]
    [InlineData(HttpStatusCode.InsufficientStorage, HttpStatusCode.InsufficientStorage, "full")]
    [InlineData(HttpStatusCode.TooManyRequests, HttpStatusCode.ServiceUnavailable, "busy")]
    [InlineData(HttpStatusCode.BadRequest, HttpStatusCode.BadGateway, "refused")]
    [InlineData(HttpStatusCode.InternalServerError, HttpStatusCode.BadGateway, "out-of-reach")]
    public async Task A_folder_that_Microsoft_does_not_make_is_not_saved(HttpStatusCode microsoftStatus, HttpStatusCode expected, string reason)
    {
        var client = await SignedIn();
        await Connected(client);
        microsoft.Instead = call => call.Method == HttpMethod.Post && call.Address.Host == "graph.microsoft.com"
            ? FakeMicrosoft.Error(microsoftStatus, "no")
            : null;

        var (status, json) = await Choose(client, new { folder = "Inbox" });

        Assert.Equal((expected, reason), (status, Text(json, "reason")));
        Assert.Equal("", (await connections.Get(Tenant("1"), default))!.Folder);
    }

    [Fact]
    public async Task A_file_with_the_name_of_the_folder_gives_409()
    {
        var client = await SignedIn();
        await Connected(client);
        microsoft.Add("Inbox", "a file");

        var (status, json) = await Choose(client, new { folder = "Inbox" });

        Assert.Equal((HttpStatusCode.Conflict, "not-a-folder"), (status, Text(json, "reason")));
    }

    [Fact]
    public async Task A_folder_without_a_connection_or_with_an_ended_sign_in_gives_409()
    {
        var client = await SignedIn();
        var (status, json) = await Choose(client, new { folder = "Inbox" });
        Assert.Equal((HttpStatusCode.Conflict, "not-connected"), (status, Text(json, "reason")));

        await Connected(client);
        microsoft.EndSignIns();
        for (var press = 0; press < 2; press++)
        {
            (status, json) = await Choose(client, new { folder = "Inbox" });
            Assert.Equal((HttpStatusCode.Conflict, "signed-out"), (status, Text(json, "reason")));
        }
    }

    [Fact]
    public async Task The_settings_show_without_a_place_when_Microsoft_is_out_of_reach_or_ended_the_sign_in()
    {
        var client = await SignedIn();
        await Connected(client);
        microsoft.Instead = _ => throw new HttpRequestException("no network");

        var offline = (await Get(client, Settings)).Json;
        Assert.True(offline.GetProperty("connected").GetBoolean());
        Assert.Null(Text(offline, "place"));
        Assert.Null(Text(offline, "trouble"));

        microsoft.Instead = null;
        microsoft.EndSignIns();
        var ended = (await Get(client, Settings)).Json;
        Assert.Null(Text(ended, "place"));
        Assert.Equal("signed-out", Text(ended, "trouble"));
    }

    [Fact]
    public async Task The_settings_do_not_wait_long_for_Microsoft()
    {
        var client = await SignedIn();
        await Connected(client);
        var arrived = new TaskCompletionSource();
        held.Before = _ =>
        {
            arrived.TrySetResult();
            return new TaskCompletionSource().Task;
        };

        var settings = Get(client, Settings);
        await arrived.Task.WaitAsync(TimeSpan.FromSeconds(30));
        Wait(10);

        var json = (await settings.WaitAsync(TimeSpan.FromSeconds(30))).Json;
        Assert.True(json.GetProperty("connected").GetBoolean());
        Assert.Null(Text(json, "place"));
    }

    [Fact]
    public async Task A_person_cannot_set_or_read_the_folder_of_another_person()
    {
        var one = await SignedIn("1");
        var two = await SignedIn("2");
        await Connected(one);
        await Choose(one, new { folder = "Mine" });

        Assert.Equal(HttpStatusCode.Conflict, (await Choose(two, new { folder = "Theirs" })).Status);
        var seen = (await Get(two, Settings)).Json;
        Assert.Null(Text(seen, "folder"));
        Assert.Null(Text(seen, "place"));

        await Connected(two, "2");
        await Choose(two, new { folder = "Theirs" });
        Assert.Equal("Mine", Text((await Get(one, Settings)).Json, "folder"));
    }

    [Theory]
    [InlineData("PUT", "/api/settings/onedrive/folder")]
    [InlineData("GET", Settings)]
    [InlineData("DELETE", Settings)]
    [InlineData("GET", Connect)]
    [InlineData("POST", Connect)]
    [InlineData("DELETE", Connect)]
    [InlineData("POST", "/api/recordings/00000000-0000-0000-0000-000000000001/inbox")]
    public async Task Without_a_session_401(string method, string path) =>
        Assert.Equal(HttpStatusCode.Unauthorized, (await Send(Anonymous(), new HttpMethod(method), path)).Status);
}
