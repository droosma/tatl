using System.Collections.Concurrent;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Adapters;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

public sealed class ExportApiTests : IDisposable
{
    private const string SpeechKey = "speechKEY-0123456789-Qq7Z";
    private const string ClaudeToken = "sk-ant-oat01-0123456789abcdef-Xy9W";
    private const string Endpoint = "https://mine.cognitiveservices.azure.com/";
    private static readonly DateTimeOffset T0 = new(2026, 12, 16, 9, 0, 0, TimeSpan.Zero);

    private sealed class MemorySteps : IStepStore
    {
        public readonly ConcurrentDictionary<(TenantId, Guid, string), StepRecord> Items = new();
        public Task<StepRecord?> Get(TenantId tenant, Guid recordingId, string step, CancellationToken ct) =>
            Task.FromResult(Items.GetValueOrDefault((tenant, recordingId, step)));
        public Task Put(TenantId tenant, StepRecord record, CancellationToken ct)
        {
            Items[(tenant, record.RecordingId, record.Step)] = record;
            return Task.CompletedTask;
        }
    }

    private sealed class Settings : IStepSettingsStore
    {
        private readonly InMemoryStepSettingsStore rows = new();
        public bool Down;
        public Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct) =>
            Down ? throw new InvalidOperationException("The database is down.") : rows.List(tenant, ct);
        public Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct) => rows.Get(tenant, step, ct);
        public Task Save(TenantId tenant, StepSetting setting, CancellationToken ct) => rows.Save(tenant, setting, ct);
    }

    private sealed class Hooked(IArtifactStore disk) : IArtifactStore
    {
        public Func<Guid, string, Task<Stream?>>? OnOpen;
        public async Task<Stream?> OpenRead(TenantId tenant, Guid recordingId, string name, CancellationToken ct) =>
            OnOpen is not null && await OnOpen(recordingId, name) is { } other ? other : await disk.OpenRead(tenant, recordingId, name, ct);
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => disk.List(t, id, ct);
        public Task Write(TenantId t, Guid id, string name, Stream content, CancellationToken ct) => disk.Write(t, id, name, content, ct);
        public string LocalPath(TenantId t, Guid id, string name) => disk.LocalPath(t, id, name);
        public string TempPath(TenantId t, Guid id, string name) => disk.TempPath(t, id, name);
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => disk.DeleteAll(t, id, ct);
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => disk.DeletePrefix(t, id, prefix, ct);
    }

    private sealed class BrokenStream(int good) : MemoryStream(new byte[good])
    {
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default) =>
            await base.ReadAsync(buffer, ct) is var read and > 0 ? read : throw new IOException("The disk failed.");
    }

    private sealed class OnFirstRead(byte[] content, Func<Task> then) : MemoryStream(content)
    {
        private bool done;
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            if (!done)
            {
                done = true;
                await then();
            }

            return await base.ReadAsync(buffer, ct);
        }
    }

    private readonly string root = Directory.CreateTempSubdirectory("tatl-export-").FullName;
    private readonly MemoryRecordings recordings = new();
    private readonly TypesApiTests.MemoryTypes types = new();
    private readonly MemorySteps steps = new();
    private readonly Settings stepSettings = new();
    private readonly InMemoryConnectionTests tests = new();
    private readonly SpeechSettingsTests.MemoryStore speech;
    private readonly ClaudeSettingsTests.MemoryStore claude;
    private readonly InMemoryRecordingJoins joins;
    private readonly MemoryUsers users = new();
    private readonly WebApplicationFactory<Program> host;
    private Hooked disk = null!;

    public ExportApiTests()
    {
        speech = new(tests);
        claude = new(tests);
        joins = new((tenant, id) => recordings.Items.TryGetValue(id, out var r) && r.Tenant == tenant);
        recordings.Deleted = joins.RecordingDeleted;
        host = Factory();
    }

    private WebApplicationFactory<Program> Factory() => new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
        .UseEnvironment("Development")
        .UseSetting("Auth:AllowedUsers", "github:1, github:2")
        .UseSetting("Auth:FakeLogin:Enabled", "true")
        .UseSetting("Storage:DataRoot", root)
        .ConfigureServices(s =>
        {
            s.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
            s.AddSingleton<IRecordingJoins>(joins);
            s.AddSingleton<IStepStore>(steps);
            s.AddSingleton<IOutputTypeRepository>(types);
            s.AddSingleton<IStepSettingsStore>(stepSettings);
            s.AddSingleton<ISpeechConnectionStore>(speech);
            s.AddSingleton<IClaudeConnectionStore>(claude);
            s.AddSingleton<IUserStore>(users);
            s.AddSingleton<IArtifactStore>(sp => disk ??= new Hooked(sp.GetRequiredService<DiskArtifactStore>()));
        }));

    public void Dispose()
    {
        host.Dispose();
        Directory.Delete(root, recursive: true);
    }

    private static TenantId Tenant(string user) => new("github", user);

    private IArtifactStore Store => host.Services.GetRequiredService<IArtifactStore>();

    private HttpClient Anonymous() =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = Anonymous();
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private async Task<Recording> Add(string user, string title, RecordingState state, params string[] files)
    {
        var r = new Recording(Guid.NewGuid(), Tenant(user), "a.m4a", "audio/mp4", 5, T0.AddMinutes(recordings.Items.Count), T0,
            title, ["Jan"], ["vertimart"], "nl-NL", state, state == RecordingState.Failed ? "speech-auth" : null);
        recordings.Items[r.Id] = r;
        foreach (var file in files)
            await Store.Write(r.Tenant, r.Id, file, new MemoryStream(Encoding.UTF8.GetBytes($"{file} of {title} " + new string('a', 500))), default);
        return r;
    }

    private static async Task<ZipArchive> Download(HttpClient client)
    {
        var response = await client.GetAsync("/api/export");
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return new ZipArchive(new MemoryStream(await response.Content.ReadAsByteArrayAsync()), ZipArchiveMode.Read);
    }

    private static byte[] Bytes(ZipArchiveEntry entry)
    {
        using var content = entry.Open();
        var copy = new MemoryStream();
        content.CopyTo(copy);
        return copy.ToArray();
    }

    private static T Json<T>(ZipArchive zip, string name) => ExportFormat.Read<T>(new MemoryStream(Bytes(zip.GetEntry(name)!)));

    private static string FolderOf(Recording r) => ExportFormat.ItemsFolder + ExportFormat.FolderOf(r) + "/";

    [Fact]
    public async Task The_zip_holds_the_settings_and_every_item_and_agrees_with_the_store()
    {
        var done = await Add("1", "done", RecordingState.Done, "original.m4a", "audio.wav", "transcript.raw.txt", "transcript.edits.json", "output.md", "output.edited.json", "clip.speakers.1.wav");
        var waiting = await Add("1", "waiting", RecordingState.AwaitingAnswers, "original.m4a", "output.draft.md");
        var failed = await Add("1", "failed", RecordingState.Failed, "original.m4a");
        var joined = await Add("1", "joined", RecordingState.Done, "original.wav", "original.2.wav", "join.json");
        await joins.Add(Tenant("1"), joined.Id, [done.Id, waiting.Id], default);
        recordings.PartRows[joined.Id] = [new RecordingPart(1, "joined.wav", "audio/wav", 5, 1), new RecordingPart(2, "joined.wav", "audio/wav", 6, 2)];
        await steps.Put(Tenant("1"), new StepRecord(done.Id, "transcribe", "abc", "transcript.raw.txt", T0), default);
        var type = await types.Add(Tenant("1"), "Meeting", "Write it.", default, "Summarizing");
        await stepSettings.Save(Tenant("1"), new StepSetting(PipelineSteps.Correct, false, "sonnet"), default);
        await speech.Save(Tenant("1"), new Uri(Endpoint), SpeechKey, default);

        var client = await SignedIn("1");
        var response = await client.GetAsync("/api/export");

        Assert.Equal("application/zip", response.Content.Headers.ContentType!.MediaType);
        Assert.True(response.Headers.CacheControl!.NoStore);
        Assert.Matches(@"^Tatl export \d{4}-\d{2}-\d{2}\.zip$", response.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
        using var zip = new ZipArchive(new MemoryStream(await response.Content.ReadAsByteArrayAsync()), ZipArchiveMode.Read);
        var expected = new List<string> { ExportFormat.TypesEntry, ExportFormat.StepsEntry, ExportFormat.SpeechEntry };
        foreach (var (r, files) in new (Recording, string[])[]
        {
            (done, ["audio.wav", "original.m4a", "output.edited.json", "output.md", "transcript.edits.json", "transcript.raw.txt"]),
            (waiting, ["original.m4a", "output.draft.md"]),
            (failed, ["original.m4a"]),
            (joined, ["join.json", "original.2.wav", "original.wav"]),
        })
        {
            expected.AddRange(files.Select(f => FolderOf(r) + f));
            expected.Add(FolderOf(r) + ExportFormat.RecordingEntry);
            var exported = Json<ExportedRecording>(zip, FolderOf(r) + ExportFormat.RecordingEntry);
            Assert.Equal((r.Id, r.Title, r.State, r.FailureReason, r.RecordedAt), (exported.Id, exported.Title, exported.State, exported.FailureReason, exported.RecordedAt));
            Assert.Equal(r.Attendees, exported.Attendees);
            Assert.Equal(r.Tags, exported.Tags);
            Assert.Equal(files, exported.Files.Select(f => f.Name));
            foreach (var file in exported.Files)
            {
                var stored = await File.ReadAllBytesAsync(Store.LocalPath(r.Tenant, r.Id, file.Name));
                var entry = zip.GetEntry(FolderOf(r) + file.Name)!;
                Assert.Equal(stored, Bytes(entry));
                Assert.Equal((stored.Length, Convert.ToHexStringLower(SHA256.HashData(stored))), ((int)file.Size, file.Sha256));
                var audio = file.Name.StartsWith("original", StringComparison.Ordinal) || file.Name == "audio.wav";
                if (audio) Assert.Equal(entry.Length, entry.CompressedLength);
                else Assert.True(entry.CompressedLength < entry.Length, $"{file.Name} is not compressed");
            }
        }

        expected.Add(ExportFormat.ManifestEntry);
        Assert.Equal(expected, zip.Entries.Select(e => e.FullName));
        var joinedItem = Json<ExportedRecording>(zip, FolderOf(joined) + ExportFormat.RecordingEntry);
        Assert.Equal([done.Id, waiting.Id], joinedItem.JoinedFrom);
        Assert.Equal([1, 2], joinedItem.Parts.Select(p => p.Number));
        var step = Assert.Single(Json<ExportedRecording>(zip, FolderOf(done) + ExportFormat.RecordingEntry).Steps);
        Assert.Equal(("transcribe", "abc", "transcript.raw.txt", T0), (step.Step, step.Fingerprint, step.ArtifactName, step.CompletedAt));
        var manifest = Json<ExportManifest>(zip, ExportFormat.ManifestEntry);
        Assert.Equal((4, 1, "dev"), (manifest.Recordings, manifest.Types, manifest.TatlVersion));
        Assert.Equal((type.Id, "Meeting", "Write it.", "Summarizing"),
            Json<ExportedTypes>(zip, ExportFormat.TypesEntry).Types.Select(t => (t.Id, t.Name, t.Instructions, t.StatusLine!)).Single());
        Assert.Contains(new StepSetting(PipelineSteps.Correct, false, "sonnet"), Json<ExportedStepSettings>(zip, ExportFormat.StepsEntry).Steps);
        Assert.Equal(Endpoint, Json<ExportedSpeech>(zip, ExportFormat.SpeechEntry).Endpoint);
    }

    [Fact]
    public async Task No_key_token_or_last_characters_are_anywhere_in_the_unpacked_file()
    {
        await Add("1", "done", RecordingState.Done, "original.m4a", "output.md");
        await speech.Save(Tenant("1"), new Uri(Endpoint), SpeechKey, default);
        await claude.Save(Tenant("1"), ClaudeToken, default);

        using var zip = await Download(await SignedIn("1"));

        var all = string.Join('\n', zip.Entries.Select(e => e.FullName + "\n" + Encoding.Latin1.GetString(Bytes(e))));
        Assert.Contains(Endpoint, all);
        foreach (var secret in new[] { SpeechKey, ClaudeToken, SpeechKey[^4..], ClaudeToken[^4..] })
            Assert.DoesNotContain(secret, all);
    }

    [Fact]
    public async Task Another_person_gets_nothing_of_this_person()
    {
        await Add("1", "secret meeting", RecordingState.Done, "original.m4a", "output.md");
        await types.Add(Tenant("1"), "secret type", "secret instructions", default);
        await speech.Save(Tenant("1"), new Uri(Endpoint), SpeechKey, default);
        var theirs = await Add("2", "own", RecordingState.Done, "output.md");

        var client = await SignedIn("2");
        using var zip = await Download(client);

        var all = string.Join('\n', zip.Entries.Select(e => e.FullName + "\n" + Encoding.UTF8.GetString(Bytes(e))));
        Assert.DoesNotContain("secret", all);
        Assert.DoesNotContain(Endpoint, all);
        Assert.Contains(zip.Entries, e => e.FullName == FolderOf(theirs) + "output.md");
        var size = await client.GetStringAsync("/api/export/size");
        Assert.Equal(1, JsonDocument.Parse(size).RootElement.GetProperty("recordings").GetInt32());
    }

    [Fact]
    public async Task A_person_without_recordings_gets_a_zip_with_the_settings()
    {
        var client = await SignedIn("1");
        using var zip = await Download(client);

        Assert.Equal([ExportFormat.TypesEntry, ExportFormat.StepsEntry, ExportFormat.SpeechEntry, ExportFormat.ManifestEntry], zip.Entries.Select(e => e.FullName));
        Assert.Null(Json<ExportedSpeech>(zip, ExportFormat.SpeechEntry).Endpoint);
        Assert.Empty(types.Items);
        Assert.Equal("""{"recordings":0,"bytes":0}""", await client.GetStringAsync("/api/export/size"));
    }

    [Fact]
    public async Task Size_counts_the_recordings_and_the_files_that_go_along()
    {
        var a = await Add("1", "a", RecordingState.Done, "original.m4a", "output.md", "clip.speakers.1.wav", "trial.key");
        await Add("1", "b", RecordingState.Uploaded);
        var expected = new FileInfo(Store.LocalPath(a.Tenant, a.Id, "original.m4a")).Length + new FileInfo(Store.LocalPath(a.Tenant, a.Id, "output.md")).Length;

        var response = await (await SignedIn("1")).GetStringAsync("/api/export/size");

        Assert.Equal($$"""{"recordings":2,"bytes":{{expected}}}""", response);
    }

    [Theory]
    [InlineData("/api/export")]
    [InlineData("/api/export/size")]
    public async Task Signed_out_is_401_and_blocked_is_403(string path)
    {
        Assert.Equal(HttpStatusCode.Unauthorized, (await Anonymous().GetAsync(path)).StatusCode);

        var client = await SignedIn("2");
        await users.SetStatus("github", "2", UserStatus.Blocked, default);
        await host.Services.GetRequiredService<UserAccess>().Reload(default);

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync(path)).StatusCode);
    }

    [Fact]
    public async Task Two_recordings_with_the_same_folder_name_get_two_folders()
    {
        foreach (var id in new[] { "11111111-0000-0000-0000-000000000001", "11111111-0000-0000-0000-000000000002" })
            recordings.Items[Guid.Parse(id)] = new Recording(Guid.Parse(id), Tenant("1"), "a.m4a", "audio/mp4", 1, T0, T0, "same", [], [], "nl-NL", RecordingState.Uploaded, null);

        using var zip = await Download(await SignedIn("1"));

        Assert.Equal(["items/2026-12-16 same (11111111)/recording.json", "items/2026-12-16 same (11111111) 2/recording.json"],
            zip.Entries.Select(e => e.FullName).Where(n => n.StartsWith("items/", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task A_recording_deleted_during_the_export_is_left_out_or_goes_complete()
    {
        var first = await Add("1", "first", RecordingState.Done, "original.m4a", "output.md");
        var second = await Add("1", "second", RecordingState.Done, "original.m4a", "output.md");
        var third = await Add("1", "third", RecordingState.Done, "original.m4a");
        disk.OnOpen = async (id, name) =>
        {
            if (id == first.Id && name == "output.md")
            {
                await recordings.Delete(Tenant("1"), second.Id, default);
                await Store.DeleteAll(Tenant("1"), second.Id, default);
            }

            if (id == third.Id) await recordings.Delete(Tenant("1"), third.Id, default);
            return null;
        };

        using var zip = await Download(await SignedIn("1"));

        Assert.Equal([FolderOf(first) + "original.m4a", FolderOf(first) + "output.md", FolderOf(first) + "recording.json"],
            zip.Entries.Select(e => e.FullName).Where(n => n.StartsWith("items/", StringComparison.Ordinal)));
        Assert.Equal(1, Json<ExportManifest>(zip, ExportFormat.ManifestEntry).Recordings);
    }

    [Fact]
    public async Task A_recording_deleted_while_it_is_sent_goes_complete()
    {
        var r = await Add("1", "going", RecordingState.Done, "original.m4a", "output.md", "transcript.raw.txt");
        var stored = new Dictionary<string, byte[]>();
        foreach (var name in new[] { "original.m4a", "output.md", "transcript.raw.txt" })
            stored[name] = await File.ReadAllBytesAsync(Store.LocalPath(r.Tenant, r.Id, name));
        var opened = 0;
        disk.OnOpen = async (_, name) =>
        {
            if (opened++ > 0) return null;
            return new OnFirstRead(await File.ReadAllBytesAsync(Store.LocalPath(r.Tenant, r.Id, name)), async () =>
            {
                await recordings.Delete(r.Tenant, r.Id, default);
                await Store.DeleteAll(r.Tenant, r.Id, default);
            });
        };

        using var zip = await Download(await SignedIn("1"));

        Assert.False(recordings.Items.ContainsKey(r.Id));
        Assert.False(File.Exists(Store.LocalPath(r.Tenant, r.Id, "output.md")));
        Assert.Equal(stored.Keys, Json<ExportedRecording>(zip, FolderOf(r) + "recording.json").Files.Select(f => f.Name));
        foreach (var (name, content) in stored) Assert.Equal(content, Bytes(zip.GetEntry(FolderOf(r) + name)!));
        Assert.Equal(1, Json<ExportManifest>(zip, ExportFormat.ManifestEntry).Recordings);
    }

    [Fact]
    public async Task A_step_that_finishes_while_the_files_are_opened_goes_along_with_its_file()
    {
        var r = await Add("1", "busy", RecordingState.Writing, "original.m4a");
        var finished = false;
        disk.OnOpen = async (_, _) =>
        {
            if (finished) return null;
            finished = true;
            await Store.Write(r.Tenant, r.Id, "output.md", new MemoryStream("new"u8.ToArray()), default);
            await steps.Put(r.Tenant, new StepRecord(r.Id, PipelineSteps.Output, "abc", "output.md", T0), default);
            recordings.Items[r.Id] = r with { State = RecordingState.Done };
            return null;
        };

        using var zip = await Download(await SignedIn("1"));

        var exported = Json<ExportedRecording>(zip, FolderOf(r) + "recording.json");
        Assert.Equal(RecordingState.Done, exported.State);
        Assert.Equal(["original.m4a", "output.md"], exported.Files.Select(f => f.Name));
        Assert.Equal("output.md", Assert.Single(exported.Steps).ArtifactName);
        Assert.Equal("new"u8.ToArray(), Bytes(zip.GetEntry(FolderOf(r) + "output.md")!));
    }

    [Fact]
    public async Task A_recording_that_keeps_changing_goes_without_the_steps_of_files_that_are_not_in_it()
    {
        var r = await Add("1", "restless", RecordingState.Writing, "original.m4a");
        await steps.Put(r.Tenant, new StepRecord(r.Id, "convert", "abc", "original.m4a", T0), default);
        var changes = 0;
        disk.OnOpen = async (_, _) =>
        {
            await steps.Put(r.Tenant, new StepRecord(r.Id, PipelineSteps.Output, $"{++changes}", "output.md", T0), default);
            return null;
        };

        using var zip = await Download(await SignedIn("1"));

        var exported = Json<ExportedRecording>(zip, FolderOf(r) + "recording.json");
        Assert.Equal(["original.m4a"], exported.Files.Select(f => f.Name));
        Assert.Equal(["convert"], exported.Steps.Select(s => s.Step));
        Assert.Equal(3, changes);
    }

    [Fact]
    public async Task A_file_that_is_gone_while_its_recording_stays_is_not_listed()
    {
        var r = await Add("1", "busy", RecordingState.Writing, "original.m4a", "output.draft.md");
        disk.OnOpen = (_, name) => name == "output.draft.md" ? throw new FileNotFoundException() : Task.FromResult<Stream?>(null);

        using var zip = await Download(await SignedIn("1"));

        Assert.Equal(["original.m4a"], Json<ExportedRecording>(zip, FolderOf(r) + "recording.json").Files.Select(f => f.Name));
        Assert.Null(zip.GetEntry(FolderOf(r) + "output.draft.md"));
    }

    [Fact]
    public async Task A_second_export_of_the_same_person_is_409_with_a_reason()
    {
        var r = await Add("1", "slow", RecordingState.Done, "output.md");
        var reading = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        disk.OnOpen = async (id, _) =>
        {
            if (id != r.Id) return null;
            reading.TrySetResult();
            await release.Task;
            return null;
        };
        var client = await SignedIn("1");
        var first = client.GetAsync("/api/export");
        await reading.Task.WaitAsync(TimeSpan.FromSeconds(30));

        var second = await client.GetAsync("/api/export");
        var other = await (await SignedIn("2")).GetAsync("/api/export");

        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Equal("""{"reason":"export-running"}""", await second.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        release.SetResult();
        Assert.Equal(HttpStatusCode.OK, (await first).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/export")).StatusCode);
    }

    [Fact]
    public async Task A_store_that_fails_before_the_first_byte_gives_an_error_and_no_zip()
    {
        stepSettings.Down = true;
        var client = await SignedIn("1");

        var response = await client.GetAsync("/api/export");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        Assert.NotEqual("application/zip", response.Content.Headers.ContentType?.MediaType);
        stepSettings.Down = false;
        Assert.Equal(HttpStatusCode.OK, (await client.GetAsync("/api/export")).StatusCode);
    }

    [Fact]
    public async Task A_person_who_stops_the_download_can_start_a_new_one()
    {
        await Add("1", "slow", RecordingState.Done, "output.md");
        var reading = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        disk.OnOpen = async (_, _) =>
        {
            reading.TrySetResult();
            await release.Task;
            return null;
        };
        var client = await SignedIn("1");
        using var stop = new CancellationTokenSource();
        var first = client.GetAsync("/api/export", stop.Token);
        await reading.Task.WaitAsync(TimeSpan.FromSeconds(30));

        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first);
        release.SetResult();

        var status = HttpStatusCode.Conflict;
        for (var i = 0; i < 100 && status == HttpStatusCode.Conflict; i++)
        {
            await Task.Delay(50);
            status = (await client.GetAsync("/api/export")).StatusCode;
        }

        Assert.Equal(HttpStatusCode.OK, status);
    }

    [Fact]
    public async Task A_file_that_cannot_be_read_halfway_is_a_failed_download()
    {
        await Add("1", "good", RecordingState.Done, "output.md");
        var bad = await Add("1", "bad", RecordingState.Done, "original.m4a");
        using var server = Factory();
        server.UseKestrel(0);
        server.StartServer();
        disk.OnOpen = (id, _) => Task.FromResult<Stream?>(id == bad.Id ? new BrokenStream(4 * 1024 * 1024) : null);
        using var http = new HttpClient(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
        {
            BaseAddress = server.CreateClient().BaseAddress,
        };
        var login = await http.GetAsync("/.auth/login/github?userId=1");
        http.DefaultRequestHeaders.Add("Cookie", login.Headers.GetValues("Set-Cookie").Select(c => c.Split(';')[0]));

        using var response = await http.GetAsync("/api/export", HttpCompletionOption.ResponseHeadersRead);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var received = new MemoryStream();
        await Assert.ThrowsAnyAsync<Exception>(async () => await (await response.Content.ReadAsStreamAsync()).CopyToAsync(received));

        Assert.Throws<InvalidDataException>(() => new ZipArchive(new MemoryStream(received.ToArray()), ZipArchiveMode.Read).Entries.Count);

        disk.OnOpen = null;
        using var zip = new ZipArchive(new MemoryStream(await http.GetByteArrayAsync("/api/export")), ZipArchiveMode.Read);
        Assert.NotNull(zip.GetEntry(ExportFormat.ManifestEntry));
    }

    [Fact]
    public void The_version_is_the_file_of_the_release_or_dev()
    {
        var app = Directory.CreateDirectory(Path.Combine(root, "release", "app")).FullName + Path.DirectorySeparatorChar;
        Assert.Equal("dev", ReleaseFolder.VersionAt(app));
        File.WriteAllText(Path.Combine(root, "release", "VERSION"), "1.2.3\n");
        Assert.Equal("1.2.3", ReleaseFolder.VersionAt(app));
    }
}
