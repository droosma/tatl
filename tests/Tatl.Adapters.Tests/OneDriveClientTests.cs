using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Tatl.Core;
using Tatl.TestSupport;

namespace Tatl.Adapters.Tests;

public sealed class OneDriveClientTests : IDisposable
{
    private const string Name = "2026-12-16 - John - Meeting.md";
    private static readonly TenantId One = new("github", "1");
    private static readonly Guid Recording = Guid.NewGuid();

    private readonly Clock time = new();
    private readonly FakeMicrosoft microsoft;
    private readonly Connections connections = new();
    private readonly Lines log = new();
    private readonly ServiceProvider services;

    public OneDriveClientTests()
    {
        microsoft = new FakeMicrosoft(time);
        services = Services(microsoft);
    }

    public void Dispose() => services.Dispose();

    private ServiceProvider Services(HttpMessageHandler handler)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["OneDrive:ClientId"] = "client-1" }).Build();
        var collection = new ServiceCollection()
            .AddLogging(b => b.SetMinimumLevel(LogLevel.Trace).AddProvider(log))
            .AddSingleton<TimeProvider>(time)
            .AddSingleton<IOneDriveConnectionStore>(connections);
        collection.AddKeyedSingleton(OneDriveClientExtensions.HttpClientKey, (_, _) => new HttpClient(handler));
        return collection.AddOneDriveClient(config).BuildServiceProvider();
    }

    private async Task<T> With<T>(Func<IOneDrive, Task<T>> call)
    {
        await using var scope = services.CreateAsyncScope();
        return await call(scope.ServiceProvider.GetRequiredService<IOneDrive>());
    }

    private Task<DeviceCode> Start() => With(d => d.StartSignIn(default));

    private Task<SignInResult> Poll(string code = "code") => With(d => d.PollSignIn(code, default));

    private Task<SaveResult> Save(InboxEntry? earlier = null, string text = "note") =>
        With(d => d.Save(One, Recording, Name, Encoding.UTF8.GetBytes(text), earlier, Keep, default));

    private readonly List<InboxEntry> kept = [];

    private Task Keep(InboxEntry entry)
    {
        kept.Add(entry);
        return Task.CompletedTask;
    }

    private void Connect() => connections.Save(One, "Piet", microsoft.NewRefreshToken(), default).Wait();

    private string Text(string id) => Encoding.UTF8.GetString(microsoft.Files.Single(f => f.Id == id).Content);

    private int Refreshes => microsoft.Calls.Count(c => c.Body.Contains("grant_type=refresh_token"));

    private static async Task<OneDriveException> Fails(Task call) => await Assert.ThrowsAsync<OneDriveException>(() => call);

    [Fact]
    public async Task The_start_asks_for_the_app_folder_only_and_takes_the_address_from_the_answer()
    {
        var code = await Start();

        var call = Assert.Single(microsoft.Calls);
        Assert.Equal("https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode", call.Address.AbsoluteUri);
        Assert.Equal("client_id=client-1&scope=Files.ReadWrite.AppFolder+offline_access", call.Body);
        Assert.Equal(("ABCD1234", "https://www.microsoft.com/link", TimeSpan.FromSeconds(5)), (code.UserCode, code.Address.AbsoluteUri, code.Pause));
        Assert.Equal(time.GetUtcNow().AddSeconds(900), code.ExpiresAt);
        Assert.Contains(code.Code, microsoft.Secrets);
    }

    [Theory]
    [InlineData("authorization_pending", SignInState.Waiting)]
    [InlineData("slow_down", SignInState.SlowDown)]
    [InlineData("authorization_declined", SignInState.Refused)]
    [InlineData("access_denied", SignInState.Refused)]
    [InlineData("expired_token", SignInState.TooLate)]
    [InlineData("bad_verification_code", SignInState.TooLate)]
    public async Task Each_answer_of_the_sign_in_has_its_state(string error, SignInState state)
    {
        microsoft.SignInError = error;

        var result = await Poll();

        Assert.Equal(new SignInResult(state), result);
        Assert.Contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code&device_code=code", microsoft.Calls[0].Body);
    }

    [Fact]
    public async Task A_sign_in_that_is_done_gives_the_account_and_the_refresh_token_without_offline_access_in_the_scope()
    {
        var result = await Poll();

        Assert.Equal((SignInState.Done, "Piet Jansen"), (result.State, result.Account));
        Assert.True(microsoft.Knows(result.RefreshToken!));
        Assert.Equal("Done", result.ToString());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_sign_in_without_an_account_name_is_still_done(bool refused)
    {
        microsoft.DisplayName = null;
        if (refused) microsoft.Instead = c => c.Method == HttpMethod.Get ? FakeMicrosoft.Error(HttpStatusCode.ServiceUnavailable, "serviceNotAvailable") : null;

        var result = await Poll();

        Assert.Equal((SignInState.Done, ""), (result.State, result.Account));
        Assert.NotNull(result.RefreshToken);
    }

    [Fact]
    public async Task A_sign_in_without_the_permission_of_the_folder_is_refused()
    {
        microsoft.Scope = "User.Read";

        Assert.Equal(OneDriveFailure.Refused, (await Fails(Poll())).Failure);
    }

    [Theory]
    [InlineData(400, """{"error":"invalid_client"}""", OneDriveFailure.Refused)]
    [InlineData(429, "{}", OneDriveFailure.Busy)]
    [InlineData(503, "<html>", OneDriveFailure.Busy)]
    [InlineData(500, "", OneDriveFailure.OutOfReach)]
    [InlineData(200, "<html>Sign in to the network</html>", OneDriveFailure.OutOfReach)]
    [InlineData(200, "[]", OneDriveFailure.OutOfReach)]
    [InlineData(200, """{"device_code":"d","user_code":"u","verification_uri":"http://example.com","expires_in":900}""", OneDriveFailure.OutOfReach)]
    public async Task A_start_or_a_question_that_fails_gives_the_reason(int status, string body, OneDriveFailure reason)
    {
        microsoft.Instead = _ => new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) };

        Assert.Equal(reason, (await Fails(Start())).Failure);
        Assert.Equal(reason, (await Fails(Poll())).Failure);
    }

    [Fact]
    public async Task A_new_note_is_created_in_the_folder_of_Tatl()
    {
        Connect();

        var saved = await Save();

        Assert.Equal((SaveOutcome.Created, Name, time.GetUtcNow()), (saved.Outcome, saved.Name, saved.SavedAt));
        Assert.Equal("note", Text(saved.ItemId));
        Assert.Equal(Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData("note"u8)), saved.ContentSha256);
        Assert.Equal(
            "https://graph.microsoft.com/v1.0/me/drive/special/approot:/2026-12-16%20-%20John%20-%20Meeting.md:/content?@microsoft.graph.conflictBehavior=rename",
            microsoft.Calls[^1].Address.AbsoluteUri);
        Assert.Equal(new InboxEntry(Recording, saved.ItemId, saved.ETag, Name, saved.SavedAt, saved.ContentSha256), saved.Entry(Recording));
    }

    private Task<FolderPlace> Ensure(string folder) => With(d => d.EnsureFolder(One, folder, default));

    private Task<FolderPlace?> Find() => With(d => d.FindFolder(One, default));

    private async Task Choose(string folder)
    {
        Connect();
        await connections.SetFolder((await connections.Get(One, default))!, folder, null, default);
    }

    [Fact]
    public async Task A_folder_is_made_level_by_level_and_its_place_is_the_one_that_Microsoft_names()
    {
        Connect();
        microsoft.AppFolder = "Second Brain/Inbox";

        var place = await Ensure("Meetings #1/Año %20");

        Assert.Equal("Second Brain/Inbox/Meetings #1/Año %20", place.Path);
        Assert.Equal(["Meetings #1", "Meetings #1/Año %20"], microsoft.Folders.Order());
        Assert.Equal(place, await Ensure("Meetings #1/Año %20"));
        Assert.Equal(2, microsoft.Calls.Count(c => c.Method == HttpMethod.Post && c.Address.Host == "graph.microsoft.com"));
    }

    private IEnumerable<FakeMicrosoft.Call> Posts =>
        microsoft.Calls.Where(c => c.Method == HttpMethod.Post && c.Address.Host == "graph.microsoft.com");

    [Theory]
    [InlineData("a", 0)]
    [InlineData("a/b", 0)]
    [InlineData("a/b/c", 0)]
    [InlineData("a/b/c/d", 0)]
    [InlineData("a/b/c", 1)]
    [InlineData("a/b/c", 2)]
    [InlineData("a/b/c", 3)]
    public async Task Each_level_is_made_on_the_id_of_its_parent(string folder, int there)
    {
        Connect();
        var parts = folder.Split('/');
        if (there > 0) await Ensure(string.Join('/', parts[..there]));
        microsoft.Calls.Clear();

        var place = await Ensure(folder);

        Assert.Equal($"Apps/Tatl/{folder}", place.Path);
        Assert.Contains(folder, microsoft.Folders);
        Assert.Equal(there == parts.Length ? 0 : parts.Length, Posts.Count());
        Assert.All(Posts, c => Assert.Matches("^/v1\\.0/me/drive/items/[^/:]+/children$", c.Address.AbsolutePath));
        Assert.Equal(Posts.Count(), Posts.Select(c => c.Address.AbsolutePath).Distinct().Count());
    }

    [Fact]
    public async Task The_fake_Microsoft_refuses_a_new_folder_on_the_address_of_the_app_folder()
    {
        using var client = new HttpClient(microsoft, disposeHandler: false);
        var token = await client.PostAsync(
            "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
            new FormUrlEncodedContent([new("grant_type", "refresh_token"), new("refresh_token", microsoft.NewRefreshToken())]));
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://graph.microsoft.com/v1.0/me/drive/special/approot/children")
        {
            Content = new StringContent("""{"name":"Inbox","folder":{}}"""),
        };
        using var json = System.Text.Json.JsonDocument.Parse(await token.Content.ReadAsStringAsync());
        request.Headers.Authorization = new("Bearer", json.RootElement.GetProperty("access_token").GetString());

        using var answer = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.BadRequest, answer.StatusCode);
        Assert.Contains("invalidRequest", await answer.Content.ReadAsStringAsync());
        Assert.Empty(microsoft.Folders);
    }

    [Theory]
    [InlineData("GET", 403, "{}", OneDriveFailure.Refused)]
    [InlineData("GET", 200, """{"name":"Tatl","folder":{}}""", OneDriveFailure.OutOfReach)]
    [InlineData("POST", 201, "{}", OneDriveFailure.OutOfReach)]
    [InlineData("POST", 404, "{}", OneDriveFailure.Busy)]
    public async Task A_parent_or_a_new_folder_that_Microsoft_does_not_tell_gives_the_reason(string method, int status, string body, OneDriveFailure reason)
    {
        Connect();
        microsoft.Instead = c =>
            c.Method.Method == method && c.Address.Host == "graph.microsoft.com"
            && (method == "POST" || c.Address.AbsolutePath.EndsWith("/special/approot"))
                ? new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) }
                : null;

        Assert.Equal(reason, (await Fails(Ensure("Inbox"))).Failure);
        Assert.Empty(microsoft.Folders);
    }

    [Fact]
    public async Task A_folder_that_is_there_already_and_has_no_id_gives_out_of_reach()
    {
        Connect();
        microsoft.Instead = c =>
            c.Method == HttpMethod.Post && c.Address.Host == "graph.microsoft.com" ? FakeMicrosoft.Error(HttpStatusCode.Conflict, "nameAlreadyExists")
            : c.Address.AbsolutePath.Contains("/items/") ? FakeMicrosoft.Json(HttpStatusCode.OK, new { name = "Inbox", folder = new { } })
            : null;

        Assert.Equal(OneDriveFailure.OutOfReach, (await Fails(Ensure("Inbox"))).Failure);
    }

    [Theory]
    [InlineData("""{"error":{"code":"invalidRequest","message":"Secret/path"}}""", "400 invalidRequest to the new folder")]
    [InlineData("""{"error":{"code":"Secret/path","message":"Secret"}}""", "400 - to the new folder")]
    [InlineData("""{"error":{"code":"Secret Name"}}""", "400 - to the new folder")]
    [InlineData("""{"error":{"code":"Secret0123456789012345678901234567890123456789012345678901234567890"}}""", "400 - to the new folder")]
    [InlineData("""{"error":{"code":7}}""", "400 - to the new folder")]
    [InlineData("""{"error":"Secret"}""", "400 - to the new folder")]
    [InlineData("<html>Secret</html>", "400 - to the new folder")]
    public async Task The_log_of_a_refused_request_has_only_the_code_of_Microsoft(string body, string line)
    {
        Connect();
        microsoft.Instead = c => c.Method == HttpMethod.Post && c.Address.Host == "graph.microsoft.com"
            ? new HttpResponseMessage(HttpStatusCode.BadRequest) { Content = new StringContent(body) }
            : null;

        Assert.Equal(OneDriveFailure.Refused, (await Fails(Ensure("Inbox"))).Failure);

        Assert.Contains(log.All, l => l.Contains(line));
        Assert.DoesNotContain(log.All, l => l.Contains("Secret"));
    }

    [Fact]
    public async Task A_folder_that_is_looked_up_is_not_made()
    {
        Connect();
        Assert.Equal("Apps/Tatl", (await Find())!.Path);

        await Choose("Inbox");
        Assert.Null(await Find());
        microsoft.Add("Inbox", "a file");
        Assert.Null(await Find());

        Assert.Empty(microsoft.Folders);
    }

    [Theory]
    [InlineData("Inbox")]
    [InlineData("Inbox/Meetings")]
    [InlineData("Work/Inbox")]
    public async Task A_file_with_the_name_of_the_folder_is_not_a_folder(string folder)
    {
        Connect();
        if (folder.StartsWith("Work")) microsoft.Add("Work", "a file");
        else microsoft.Add("Inbox", "a file");

        Assert.Equal(OneDriveFailure.NotAFolder, (await Fails(Ensure(folder))).Failure);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(3)]
    public async Task A_file_in_the_way_at_each_level_is_not_a_folder(int level)
    {
        Connect();
        string[] parts = ["a", "b", "c", "d"];
        if (level > 0) await Ensure(string.Join('/', parts[..level]));
        microsoft.Add(parts[level], "a file", string.Join('/', parts[..level]));

        Assert.Equal(OneDriveFailure.NotAFolder, (await Fails(Ensure("a/b/c/d"))).Failure);
    }

    [Fact]
    public async Task A_new_note_goes_to_the_folder_and_a_deleted_folder_is_made_again()
    {
        await Choose("Meetings/Inbox");

        var first = await Save();
        microsoft.DeleteFolder("Meetings");
        var second = await Save(first.Entry(Recording));

        Assert.Equal(SaveOutcome.GoneFromInbox, second.Outcome);
        Assert.Equal("Meetings/Inbox", Assert.Single(microsoft.Files).Folder);
    }

    private async Task<string?> FolderId() => (await connections.Get(One, default))!.FolderId;

    [Fact]
    public async Task A_folder_that_the_person_moved_keeps_the_notes_and_tells_its_present_place()
    {
        await Choose("Meetings/Inbox");
        await Save();
        var id = await FolderId();
        microsoft.MoveFolder("Meetings/Inbox", "Work/Inbox #1");

        var place = await Find();
        await Save();

        Assert.Equal(new FolderPlace("Apps/Tatl/Work/Inbox #1", id), place);
        Assert.Equal(["Work/Inbox #1", "Work/Inbox #1"], microsoft.Files.Select(f => f.Folder));
        Assert.DoesNotContain("Meetings/Inbox", microsoft.Folders);
        Assert.Equal(id, await FolderId());
    }

    [Fact]
    public async Task A_folder_that_was_moved_out_of_the_folder_of_Tatl_is_made_again_at_its_path()
    {
        await Choose("Inbox");
        await Save();
        var id = await FolderId();
        microsoft.MoveFolderOut("Inbox");

        Assert.Null(await Find());
        await Save();

        Assert.Equal("Inbox", Assert.Single(microsoft.Files).Folder);
        Assert.NotEqual(id, await FolderId());
    }

    [Theory]
    [InlineData(429, OneDriveFailure.Busy)]
    [InlineData(500, OneDriveFailure.OutOfReach)]
    [InlineData(200, OneDriveFailure.OutOfReach)]
    public async Task A_kept_folder_that_Microsoft_cannot_tell_gives_the_reason_and_makes_no_second_folder(int status, OneDriveFailure reason)
    {
        await Choose("Inbox");
        await Save();
        microsoft.MoveFolder("Inbox", "Work");
        microsoft.Instead = c => c.Method == HttpMethod.Get && c.Address.AbsolutePath.Contains("/items/")
            ? new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent("{}") }
            : null;

        Assert.Equal(reason, (await Fails(Find())).Failure);
        Assert.Equal(reason, (await Fails(Save())).Failure);
        Assert.Equal("Work", Assert.Single(microsoft.Folders));
        Assert.Single(microsoft.Files);
    }

    [Fact]
    public async Task A_folder_that_goes_away_before_the_write_gives_busy_and_the_next_save_makes_it()
    {
        await Choose("Inbox");
        microsoft.Instead = c => c.Method == HttpMethod.Put ? FakeMicrosoft.Error(HttpStatusCode.NotFound, "itemNotFound") : null;

        Assert.Equal(OneDriveFailure.Busy, (await Fails(Save())).Failure);

        microsoft.Instead = null;
        microsoft.DeleteFolder("Inbox");
        await Save();
        Assert.Equal("Inbox", Assert.Single(microsoft.Files).Folder);
    }

    [Fact]
    public async Task Two_saves_that_make_the_folder_at_the_same_time_both_succeed()
    {
        await Choose("Inbox");
        var both = new TaskCompletionSource();
        var lookups = 0;
        var late = new Held(microsoft, async request =>
        {
            if (request.Method != HttpMethod.Post || request.RequestUri!.Host != "graph.microsoft.com") return;
            if (Interlocked.Increment(ref lookups) == 2) both.SetResult();
            await both.Task.WaitAsync(TimeSpan.FromSeconds(30));
        });
        await using var wired = Services(late);
        async Task<SaveResult> Run(string name)
        {
            await using var scope = wired.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<IOneDrive>().Save(One, Guid.NewGuid(), name, "note"u8.ToArray(), null, _ => Task.CompletedTask, default);
        }

        await Task.WhenAll(Run("a.md"), Run("b.md"));

        Assert.Equal(["Inbox", "Inbox"], microsoft.Files.Select(f => f.Folder));
        Assert.Equal("Inbox", Assert.Single(microsoft.Folders));
    }

    private sealed class Held(HttpMessageHandler inner, Func<HttpRequestMessage, Task> before) : DelegatingHandler(inner)
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            await before(request);
            return await base.SendAsync(request, ct);
        }
    }

    [Theory]
    [InlineData("GET", 429, OneDriveFailure.Busy)]
    [InlineData("GET", 500, OneDriveFailure.OutOfReach)]
    [InlineData("GET", 200, OneDriveFailure.OutOfReach)]
    [InlineData("POST", 400, OneDriveFailure.Refused)]
    [InlineData("POST", 403, OneDriveFailure.Refused)]
    [InlineData("POST", 507, OneDriveFailure.Full)]
    [InlineData("POST", 409, OneDriveFailure.Busy)]
    public async Task A_folder_that_Microsoft_does_not_take_gives_the_reason_and_writes_no_note(string method, int status, OneDriveFailure reason)
    {
        await Choose("Inbox");
        microsoft.Instead = c => c.Method.Method == method && c.Address.Host == "graph.microsoft.com"
            ? new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent("{}") }
            : null;

        Assert.Equal(reason, (await Fails(Ensure("Inbox"))).Failure);
        Assert.Equal(reason, (await Fails(Save())).Failure);
        Assert.Empty(microsoft.Files);
    }

    [Fact]
    public async Task A_folder_without_a_place_in_the_answer_has_no_place()
    {
        Connect();
        microsoft.Instead = c => c.Method == HttpMethod.Get ? FakeMicrosoft.Json(HttpStatusCode.OK, new { name = "Tatl", folder = new { } }) : null;

        Assert.Null((await Ensure("")).Path);
    }

    [Fact]
    public async Task A_file_with_the_same_name_is_not_overwritten()
    {
        Connect();
        var other = microsoft.Add(Name, "of somebody else");

        var saved = await Save();

        Assert.Equal((SaveOutcome.Created, "2026-12-16 - John - Meeting 1.md"), (saved.Outcome, saved.Name));
        Assert.Equal("of somebody else", Text(other.Id));
    }

    [Fact]
    public async Task A_note_without_a_change_in_the_inbox_is_replaced()
    {
        Connect();
        var first = (await Save()).Entry(Recording);

        var second = await Save(first, "new text");

        Assert.Equal((SaveOutcome.Replaced, first.ItemId), (second.Outcome, second.ItemId));
        Assert.NotEqual(first.ETag, second.ETag);
        Assert.Equal(first.ETag, microsoft.Calls[^1].IfMatch);
        Assert.Equal("new text", Text(Assert.Single(microsoft.Files).Id));
    }

    [Fact]
    public async Task A_note_that_was_changed_in_the_inbox_stays_and_a_new_file_is_written()
    {
        Connect();
        var first = (await Save()).Entry(Recording);
        microsoft.Edit(first.ItemId, "my own words");

        var second = await Save(first, "new text");

        Assert.Equal((SaveOutcome.ChangedInInbox, "2026-12-16 - John - Meeting 1.md"), (second.Outcome, second.Name));
        Assert.Equal("my own words", Text(first.ItemId));
        Assert.Equal("new text", Text(second.ItemId));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_note_that_was_moved_gets_a_new_file(bool forbidden)
    {
        Connect();
        var first = (await Save()).Entry(Recording);
        microsoft.Move(first.ItemId);
        if (forbidden) microsoft.Instead = c => c.IfMatch is null ? null : FakeMicrosoft.Error(HttpStatusCode.Forbidden, "accessDenied");

        var second = await Save(first);

        Assert.Equal((SaveOutcome.GoneFromInbox, Name), (second.Outcome, second.Name));
        Assert.NotEqual(first.ItemId, second.ItemId);
    }

    [Fact]
    public async Task The_access_token_is_used_again_until_it_is_too_old_and_each_new_refresh_token_is_stored()
    {
        Connect();
        var first = await connections.UnprotectToken(One, default);
        await Save();
        var second = await connections.UnprotectToken(One, default);
        await Save();
        Assert.Equal(1, Refreshes);

        time.Advance(TimeSpan.FromSeconds(3550));
        await Save();

        Assert.Equal(2, Refreshes);
        var third = await connections.UnprotectToken(One, default);
        Assert.Equal(3, new[] { first, second, third }.Distinct().Count());
        Assert.True(microsoft.Knows(third!));
    }

    [Fact]
    public async Task An_access_token_that_Microsoft_no_longer_takes_is_replaced_one_time()
    {
        Connect();
        await Save();
        microsoft.EndAccessTokens();

        Assert.Equal(SaveOutcome.Created, (await Save()).Outcome);
        Assert.Equal(2, Refreshes);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_folder_that_refuses_each_access_token_marks_the_connection(bool cached)
    {
        Connect();
        if (cached) await Save();
        microsoft.Instead = c => c.Method == HttpMethod.Put ? FakeMicrosoft.Error(HttpStatusCode.Unauthorized, "unauthenticated") : null;

        Assert.Equal(OneDriveFailure.SignedOut, (await Fails(Save())).Failure);

        Assert.NotNull((await connections.Get(One, default))!.Trouble);
        Assert.Equal(cached ? 2 : 1, Refreshes);
    }

    [Theory]
    [InlineData("invalid_grant")]
    [InlineData("interaction_required")]
    [InlineData("consent_required")]
    public async Task A_refresh_token_that_is_refused_marks_the_connection_and_writes_nothing(string error)
    {
        Connect();
        microsoft.Instead = _ => FakeMicrosoft.Json(HttpStatusCode.BadRequest, new { error });

        Assert.Equal(OneDriveFailure.SignedOut, (await Fails(Save())).Failure);

        Assert.NotNull((await connections.Get(One, default))!.Trouble);
        Assert.Single(microsoft.Calls);
        Assert.Contains(log.All, l => l.Contains("ended the OneDrive sign-in"));
    }

    [Theory]
    [InlineData(400, """{"error":"invalid_client"}""", OneDriveFailure.Refused)]
    [InlineData(503, "{}", OneDriveFailure.Busy)]
    [InlineData(200, "<html>", OneDriveFailure.OutOfReach)]
    public async Task A_refresh_that_fails_for_another_reason_keeps_the_connection(int status, string body, OneDriveFailure reason)
    {
        Connect();
        microsoft.Instead = _ => new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) };

        Assert.Equal(reason, (await Fails(Save())).Failure);
        Assert.Null((await connections.Get(One, default))!.Trouble);
    }

    [Fact]
    public async Task A_person_without_a_connection_or_with_a_token_that_does_not_decrypt_is_signed_out()
    {
        Assert.Equal(OneDriveFailure.SignedOut, (await Fails(Save())).Failure);

        Connect();
        connections.Token = null;
        Assert.Equal(OneDriveFailure.SignedOut, (await Fails(Save())).Failure);

        Assert.NotNull((await connections.Get(One, default))!.Trouble);
        Assert.Empty(microsoft.Calls);
    }

    [Fact]
    public async Task A_disconnect_during_the_refresh_writes_nothing()
    {
        Connect();
        microsoft.Instead = _ =>
        {
            connections.Delete(One, default).Wait();
            return null;
        };

        Assert.Equal(OneDriveFailure.SignedOut, (await Fails(Save())).Failure);
        Assert.Empty(microsoft.Files);
    }

    [Theory]
    [InlineData(429, "{}", OneDriveFailure.Busy)]
    [InlineData(503, "{}", OneDriveFailure.Busy)]
    [InlineData(409, "{}", OneDriveFailure.Busy)]
    [InlineData(423, "{}", OneDriveFailure.Busy)]
    [InlineData(507, "{}", OneDriveFailure.Full)]
    [InlineData(400, "{}", OneDriveFailure.Refused)]
    [InlineData(403, "{}", OneDriveFailure.Refused)]
    [InlineData(500, "{}", OneDriveFailure.OutOfReach)]
    [InlineData(302, "", OneDriveFailure.OutOfReach)]
    [InlineData(200, "<html>", OneDriveFailure.OutOfReach)]
    [InlineData(201, """{"id":"item-9"}""", OneDriveFailure.OutOfReach)]
    public async Task A_write_that_fails_gives_the_reason_and_the_pause(int status, string body, OneDriveFailure reason)
    {
        Connect();
        microsoft.Instead = c =>
        {
            if (c.Method != HttpMethod.Put) return null;
            var answer = new HttpResponseMessage((HttpStatusCode)status) { Content = new StringContent(body) };
            answer.Headers.Location = new Uri("https://example.com/elsewhere");
            if (status is 429 or 503) answer.Headers.RetryAfter = new(TimeSpan.FromSeconds(42));
            return answer;
        };

        var failure = await Fails(Save());

        Assert.Equal(reason, failure.Failure);
        Assert.Equal(status is 429 or 503 ? TimeSpan.FromSeconds(42) : null, failure.RetryAfter);
        Assert.DoesNotContain(microsoft.Calls, c => c.Address.Host == "example.com");
    }

    [Fact]
    public async Task A_pause_that_is_a_time_is_the_time_from_now()
    {
        Connect();
        microsoft.Instead = c =>
        {
            var answer = FakeMicrosoft.Error(HttpStatusCode.TooManyRequests, "activityLimitReached");
            answer.Headers.RetryAfter = new(time.GetUtcNow().AddSeconds(30));
            return answer;
        };

        Assert.Equal(TimeSpan.FromSeconds(30), (await Fails(Save())).RetryAfter);
    }

    [Fact]
    public async Task A_replace_that_fails_for_another_reason_writes_no_second_file()
    {
        Connect();
        var first = (await Save()).Entry(Recording);
        microsoft.Instead = c => c.IfMatch is null ? null : FakeMicrosoft.Error(HttpStatusCode.TooManyRequests, "activityLimitReached");

        Assert.Equal(OneDriveFailure.Busy, (await Fails(Save(first))).Failure);
        Assert.Single(microsoft.Files);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task No_network_or_no_answer_in_time_is_out_of_reach(bool timeout)
    {
        Connect();
        microsoft.Instead = _ => throw (timeout ? new TaskCanceledException() : new HttpRequestException("No route to host"));

        Assert.Equal(OneDriveFailure.OutOfReach, (await Fails(Start())).Failure);
        Assert.Equal(OneDriveFailure.OutOfReach, (await Fails(Poll())).Failure);
        Assert.Equal(OneDriveFailure.OutOfReach, (await Fails(Save())).Failure);
        Assert.Null((await connections.Get(One, default))!.Trouble);
    }

    [Fact]
    public async Task A_call_that_the_caller_cancels_is_not_a_failure_of_Microsoft()
    {
        using var cancel = new CancellationTokenSource();
        microsoft.Instead = _ =>
        {
            cancel.Cancel();
            throw new TaskCanceledException();
        };

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => With(d => d.StartSignIn(cancel.Token)));
    }

    [Fact]
    public void The_real_handler_follows_no_redirect()
    {
        using var handler = OneDriveClientExtensions.Handler();

        Assert.False(handler.AllowAutoRedirect);
    }

    [Fact]
    public async Task No_token_is_in_the_log_or_in_the_telemetry()
    {
        var traced = new ConcurrentQueue<string>();
        using var listener = new ActivityListener
        {
            ShouldListenTo = s => s.Name == "System.Net.Http",
            Sample = (ref ActivityCreationOptions<ActivityContext> _) => ActivitySamplingResult.AllDataAndRecorded,
            ActivityStopped = a => traced.Enqueue(string.Join(' ', a.TagObjects.Select(t => $"{t.Key}={t.Value}")) + a.DisplayName),
        };
        ActivitySource.AddActivityListener(listener);
        using var server = new Loopback(microsoft);
        await using var wired = Services(new Loopback.Route(server.Port));

        async Task<T> Call<T>(Func<IOneDrive, Task<T>> call)
        {
            await using var scope = wired.CreateAsyncScope();
            return await call(scope.ServiceProvider.GetRequiredService<IOneDrive>());
        }

        var code = await Call(d => d.StartSignIn(default));
        var signedIn = await Call(d => d.PollSignIn(code.Code, default));
        await connections.Save(One, signedIn.Account!, signedIn.RefreshToken!, default);
        var saved = await Call(d => d.Save(One, Recording, Name, "note"u8.ToArray(), null, Keep, default));
        microsoft.EndAccessTokens();
        await Call(d => d.Save(One, Recording, Name, "note"u8.ToArray(), saved.Entry(Recording), Keep, default));
        var note = Assert.Single(microsoft.Files);
        microsoft.Edit(note.Id, "note");
        await Call(d => d.Save(One, Recording, Name, "note"u8.ToArray(), saved.Entry(Recording), Keep, default));
        Assert.Contains(microsoft.Calls, c => c.Address.Host == FakeMicrosoft.DownloadHost);
        microsoft.EndSignIns();
        await Fails(Call(d => d.Save(One, Recording, Name, "note"u8.ToArray(), null, Keep, default)));

        Assert.Contains(traced, t => t.Contains("url.full=") && t.Contains("/oauth2/v2.0/token"));
        Assert.Contains(traced, t => t.Contains("/v1.0/me/drive"));
        Assert.DoesNotContain(traced, t => t.Contains("Meeting"));
        Assert.DoesNotContain(traced, t => t.Contains("/personal/download"));
        Assert.Contains(log.All, l => l.Contains("ended the OneDrive sign-in"));
        Assert.True(microsoft.Secrets.Count >= 5);
        var written = log.All.Concat(traced).ToList();
        foreach (var secret in microsoft.Secrets)
        {
            var random = secret[(secret.IndexOf('!') + 1)..];
            Assert.DoesNotContain(written, line => line.Contains(random));
        }
    }

    /// <summary>A real server on this machine, so that the real handler writes its real telemetry.</summary>
    private sealed class Loopback : IDisposable
    {
        private readonly HttpListener listener = new();

        public Loopback(FakeMicrosoft microsoft)
        {
            using (var probe = new TcpListener(IPAddress.Loopback, 0))
            {
                probe.Start();
                Port = ((IPEndPoint)probe.LocalEndpoint).Port;
            }

            listener.Prefixes.Add($"http://127.0.0.1:{Port}/");
            listener.Start();
            _ = Serve(new HttpMessageInvoker(microsoft, disposeHandler: false));
        }

        public int Port { get; }

        public void Dispose() => listener.Close();

        private async Task Serve(HttpMessageInvoker microsoft)
        {
            while (listener.IsListening)
            {
                HttpListenerContext context;
                try
                {
                    context = await listener.GetContextAsync();
                }
                catch (Exception e) when (e is HttpListenerException or ObjectDisposedException)
                {
                    return;
                }

                var incoming = context.Request;
                using var body = new MemoryStream();
                await incoming.InputStream.CopyToAsync(body);
                using var request = new HttpRequestMessage(new HttpMethod(incoming.HttpMethod), "https:/" + incoming.RawUrl)
                {
                    Content = new ByteArrayContent(body.ToArray()),
                };
                foreach (var header in new[] { "Authorization", "If-Match" })
                {
                    if (incoming.Headers[header] is { } value) request.Headers.TryAddWithoutValidation(header, value);
                }

                using var answer = await microsoft.SendAsync(request, default);
                context.Response.StatusCode = (int)answer.StatusCode;
                if (answer.Headers.Location is { } location) context.Response.RedirectLocation = location.ToString();
                await context.Response.OutputStream.WriteAsync(await answer.Content.ReadAsByteArrayAsync());
                context.Response.Close();
            }
        }

        /// <summary>Sends <c>https://host/path</c> to <c>http://127.0.0.1/host/path</c>.</summary>
        public sealed class Route(int port) : DelegatingHandler(OneDriveClientExtensions.Handler())
        {
            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            {
                var address = request.RequestUri!;
                request.RequestUri = new Uri($"http://127.0.0.1:{port}/{address.Host}{address.PathAndQuery}");
                return base.SendAsync(request, cancellationToken);
            }
        }
    }

    private sealed class Clock : TimeProvider
    {
        private DateTimeOffset now = new(2026, 12, 26, 12, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => now;
        public void Advance(TimeSpan by) => now += by;
    }

    private sealed class Connections : IOneDriveConnectionStore
    {
        private OneDriveConnection? connection;

        public string? Token { get; set; }

        public Task Save(TenantId tenant, string account, string refreshToken, CancellationToken ct)
        {
            connection = new OneDriveConnection(tenant, account, DateTimeOffset.UtcNow, null);
            Token = refreshToken;
            return Task.CompletedTask;
        }

        public Task<OneDriveConnection?> Get(TenantId tenant, CancellationToken ct) =>
            Task.FromResult(connection?.Tenant == tenant ? connection : null);

        public Task<string?> UnprotectToken(TenantId tenant, CancellationToken ct) => Task.FromResult(Token);

        public Task<bool> ReplaceToken(OneDriveConnection of, string refreshToken, CancellationToken ct)
        {
            if (connection?.SavedAt != of.SavedAt) return Task.FromResult(false);
            Token = refreshToken;
            return Task.FromResult(true);
        }

        public Task<bool> MarkTrouble(OneDriveConnection of, string reason, CancellationToken ct)
        {
            if (connection?.SavedAt != of.SavedAt) return Task.FromResult(false);
            connection = connection with { Trouble = reason };
            return Task.FromResult(true);
        }

        public Task<bool> SetFolder(OneDriveConnection of, string folder, string? folderId, CancellationToken ct)
        {
            if (connection?.SavedAt != of.SavedAt) return Task.FromResult(false);
            connection = connection with { Folder = folder, FolderId = folderId };
            return Task.FromResult(true);
        }

        public Task<bool> SetFolderId(OneDriveConnection of, string folderId, CancellationToken ct)
        {
            if (connection?.SavedAt != of.SavedAt || connection.Folder != of.Folder) return Task.FromResult(false);
            connection = connection with { FolderId = folderId };
            return Task.FromResult(true);
        }

        public Task Delete(TenantId tenant, CancellationToken ct)
        {
            connection = null;
            return Task.CompletedTask;
        }
    }

    private sealed class Lines : ILoggerProvider, ILogger
    {
        private readonly ConcurrentQueue<string> lines = new();
        public IEnumerable<string> All => lines;
        public ILogger CreateLogger(string categoryName) => this;
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            lines.Enqueue(formatter(state, exception) + exception);
        public void Dispose()
        {
        }
    }
}
