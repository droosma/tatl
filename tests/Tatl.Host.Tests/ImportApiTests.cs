using System.Net.Http.Json;
using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Testcontainers.PostgreSql;
using tusdotnet.Stores;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Host.Tests;

public sealed class ImportDatabase : IAsyncLifetime
{
    private readonly PostgreSqlContainer container = new PostgreSqlBuilder("postgres:17-alpine").Build();

    public string New() => new Npgsql.NpgsqlConnectionStringBuilder(container.GetConnectionString()) { Database = "t" + Guid.NewGuid().ToString("N") }.ConnectionString;

    public async Task Reachable(string database, bool reachable)
    {
        var name = new Npgsql.NpgsqlConnectionStringBuilder(database).Database;
        await using var admin = new Npgsql.NpgsqlConnection(container.GetConnectionString());
        await admin.OpenAsync();
        await using var command = admin.CreateCommand();
        command.CommandText = $"ALTER DATABASE {name} ALLOW_CONNECTIONS {(reachable ? "true" : "false")}";
        await command.ExecuteNonQueryAsync();
        if (reachable) return;
        command.CommandText = $"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '{name}'";
        await command.ExecuteNonQueryAsync();
    }

    public Task InitializeAsync() => container.StartAsync();
    public Task DisposeAsync() => container.DisposeAsync().AsTask();
}

[Trait("Backend", "Postgres")]
public sealed class ImportApiTests(ImportDatabase databases, Xunit.Abstractions.ITestOutputHelper output) : IClassFixture<ImportDatabase>, IDisposable
{
    private const string Endpoint = "https://mine.cognitiveservices.azure.com/";
    private static readonly DateTimeOffset T0 = new(2026, 12, 16, 9, 0, 0, TimeSpan.Zero);
    private readonly List<IDisposable> cleanup = [];

    private sealed class Disk : IDiskSpace
    {
        public long Free = 100L << 30;
        public long FreeBytes(string path) => Free;
    }

    private sealed class Hooked(IArtifactStore disk) : IArtifactStore
    {
        public Func<Guid, string, CancellationToken, Task>? OnWrite;
        public async Task Write(TenantId t, Guid id, string name, Stream content, CancellationToken ct)
        {
            if (OnWrite is not null) await OnWrite(id, name, ct);
            await disk.Write(t, id, name, content, ct);
        }

        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => disk.OpenRead(t, id, name, ct);
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => disk.List(t, id, ct);
        public string LocalPath(TenantId t, Guid id, string name) => disk.LocalPath(t, id, name);
        public string TempPath(TenantId t, Guid id, string name) => disk.TempPath(t, id, name);
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => disk.DeleteAll(t, id, ct);
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => disk.DeletePrefix(t, id, prefix, ct);
    }

    private sealed class HookedFiles : IUploadFiles
    {
        private readonly DiskUploadFiles disk = new();
        public Func<string, Func<string[]>, string[]>? OnList;
        public Action<string>? OnProgress;
        public string[] List(string directory, string pattern) =>
            OnList is { } hook ? hook(pattern, () => disk.List(directory, pattern)) : disk.List(directory, pattern);

        public Task<UploadProgress> Progress(TusDiskStore store, string fileId, CancellationToken ct)
        {
            OnProgress?.Invoke(fileId);
            return disk.Progress(store, fileId, ct);
        }
    }

    private sealed class BrokenImport : IImportStore
    {
        public Task<Guid> TargetId(TenantId tenant, Guid source, CancellationToken ct) => throw new InvalidOperationException("The database is down.");
        public Task<IReadOnlyDictionary<Guid, Guid>> AddTypes(TenantId tenant, IReadOnlyList<ExportedType> types, TypeSeed seed, CancellationToken ct) => throw new InvalidOperationException("The database is down.");
        public Task<int> AddStepSettings(TenantId tenant, IReadOnlyList<StepSetting> settings, CancellationToken ct) => throw new InvalidOperationException("The database is down.");
        public Task<ImportOutcome> Add(TenantId tenant, Guid id, ExportedRecording recording, IReadOnlyDictionary<Guid, Guid> types, CancellationToken ct) => throw new InvalidOperationException("The database is down.");
        public Task Join(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct) => throw new InvalidOperationException("The database is down.");
    }

    private sealed class NoAzure : IFastTranscriptionClient
    {
        public Task<string> Transcribe(FastTranscriptionRequest request, CancellationToken ct) => throw new InvalidOperationException("Azure was called.");
    }

    private sealed class Tatl : IDisposable
    {
        private readonly string? ownRoot;
        public readonly string Root;
        public readonly string Database;
        public readonly Disk Space = new();
        public Hooked Store = null!;
        public readonly WebApplicationFactory<Program> Host;

        public Tatl(string database, string? root = null, Action<IServiceCollection>? services = null, Dictionary<string, string>? settings = null)
        {
            Database = database;
            Root = root ?? (ownRoot = Directory.CreateTempSubdirectory("tatl-import-").FullName);
            Host = new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
            {
                b.UseEnvironment("Development")
                    .UseSetting("Auth:AllowedUsers", "github:1, github:2")
                    .UseSetting("Auth:FakeLogin:Enabled", "true")
                    .UseSetting("Storage:DataRoot", Root)
                    .UseSetting("ConnectionStrings:Tatl", Database)
                    .UseSetting("Database:MigrateOnStart", "true")
                    .UseSetting("Import:SweepInterval", "00:00:00.2")
                    .ConfigureServices(s =>
                    {
                        s.AddSingleton<IDiskSpace>(Space);
                        s.AddSingleton<IArtifactStore>(sp => Store ??= new Hooked(sp.GetRequiredService<DiskArtifactStore>()));
                        services?.Invoke(s);
                    });
                foreach (var (key, value) in settings ?? []) b.UseSetting(key, value);
            });
            _ = Host.Server;
            Store = (Hooked)Host.Services.GetRequiredService<IArtifactStore>();
        }

        public async Task<HttpClient> As(string userId)
        {
            var client = Host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
            await client.GetAsync($"/.auth/login/github?userId={userId}&userDetails=login{userId}");
            return client;
        }

        public async Task<T> With<TService, T>(Func<TService, Task<T>> work) where TService : notnull
        {
            using var scope = Host.Services.CreateScope();
            return await work(scope.ServiceProvider.GetRequiredService<TService>());
        }

        public Task<List<Recording>> Recordings(string user) =>
            With<IRecordingRepository, List<Recording>>(async r => [.. (await r.List(TenantOf(user), default)).OrderBy(x => x.UploadedAt)]);

        public string[] ImportFiles() => Directory.Exists(Path.Combine(Root, ".imports"))
            ? [.. Directory.GetFiles(Path.Combine(Root, ".imports")).Select(f => Path.GetFileName(f))] : [];

        public string[] RecordingFolders(string user) => Directory.Exists(Path.Combine(Root, "github", user))
            ? [.. Directory.GetDirectories(Path.Combine(Root, "github", user)).Select(f => Path.GetFileName(f)).Order()] : [];

        public void Dispose()
        {
            Host.Dispose();
            if (ownRoot is not null && Directory.Exists(ownRoot)) Directory.Delete(ownRoot, recursive: true);
        }
    }

    public void Dispose()
    {
        foreach (var item in cleanup.AsEnumerable().Reverse()) item.Dispose();
    }

    private Tatl Start(string? database = null, string? root = null, Action<IServiceCollection>? services = null, Dictionary<string, string>? settings = null)
    {
        var tatl = new Tatl(database ?? databases.New(), root, services, settings);
        cleanup.Add(tatl);
        return tatl;
    }

    private static TenantId TenantOf(string user) => new("github", user);

    private static async Task<HttpResponseMessage> Create(HttpClient client, long length)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/import/upload");
        request.Headers.Add("Tus-Resumable", "1.0.0");
        request.Headers.Add("Upload-Length", length.ToString());
        request.Content = new ByteArrayContent([]);
        return await client.SendAsync(request);
    }

    private static HttpRequestMessage Patch(Uri location, byte[] content)
    {
        var request = new HttpRequestMessage(HttpMethod.Patch, location);
        request.Headers.Add("Tus-Resumable", "1.0.0");
        request.Headers.Add("Upload-Offset", "0");
        request.Content = new ByteArrayContent(content);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/offset+octet-stream");
        return request;
    }

    private static async Task<Uri> Upload(HttpClient client, byte[] zip)
    {
        var created = await Create(client, zip.Length);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var location = created.Headers.Location!;
        Assert.Equal(HttpStatusCode.NoContent, (await client.SendAsync(Patch(location, zip))).StatusCode);
        return location;
    }

    private static async Task<JsonElement> Get(HttpClient client) => JsonDocument.Parse(await client.GetStringAsync("/api/import")).RootElement;

    private static async Task<JsonElement> Finished(HttpClient client)
    {
        for (var i = 0; i < 600; i++)
        {
            var state = await Get(client);
            if (state.GetProperty("phase").GetString() is "done" or "refused") return state;
            await Task.Delay(50);
        }

        throw new TimeoutException("The import did not end.");
    }

    private static async Task<JsonElement> Import(HttpClient client, byte[] zip)
    {
        await Upload(client, zip);
        return await Finished(client);
    }

    private static int Number(JsonElement state, string name) => state.GetProperty(name).GetInt32();

    private static string? Text(JsonElement state, string name) => state.GetProperty(name).GetString();

    private static string Sha(byte[] content) => Convert.ToHexStringLower(SHA256.HashData(content));

    private static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);

    private static ExportedRecording Item(string title, params (string Name, byte[] Content)[] files) =>
        new(ExportFormat.Current, Guid.NewGuid(), title, T0, T0, ["Ann"], ["team"], "nl-NL", RecordingState.Done, null, null, true, null, null,
            "a.m4a", "audio/mp4", 3, [], [], [], [.. files.Select(f => new ExportedFile(f.Name, f.Content.Length, Sha(f.Content)))]);

    private static ExportedRecording Two(string title) => Item(title, ("original.m4a", Utf8(title + " audio")), ("output.md", Utf8(title + " text")));

    private static Dictionary<string, byte[]> Entries(params ExportedRecording[] items)
    {
        var entries = new Dictionary<string, byte[]>
        {
            [ExportFormat.ManifestEntry] = ExportFormat.Write(new ExportManifest(ExportFormat.Current, "dev", T0, items.Length, 0)),
        };
        foreach (var item in items)
        {
            var folder = $"items/{item.Title}/";
            foreach (var file in item.Files) entries[folder + file.Name] = Utf8($"{item.Title} {(file.Name == "output.md" ? "text" : "audio")}");
            entries[folder + "recording.json"] = ExportFormat.Write(item);
        }

        return entries;
    }

    private static byte[] Zip(IEnumerable<KeyValuePair<string, byte[]>> entries, CompressionLevel level = CompressionLevel.Optimal, Action<ZipArchiveEntry>? each = null)
    {
        var stream = new MemoryStream();
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var (name, content) in entries)
            {
                var entry = zip.CreateEntry(name, level);
                each?.Invoke(entry);
                using var target = entry.Open();
                target.Write(content);
            }
        }

        return stream.ToArray();
    }

    private static byte[] SaysSize(byte[] zip, int real, int said)
    {
        var find = BitConverter.GetBytes(real);
        var changed = 0;
        for (var i = 0; i <= zip.Length - 4; i++)
        {
            if (!zip.AsSpan(i, 4).SequenceEqual(find)) continue;
            BitConverter.GetBytes(said).CopyTo(zip, i);
            changed++;
        }

        Assert.True(changed >= 2);
        return zip;
    }

    private static async Task<Dictionary<string, byte[]>> Export(HttpClient client)
    {
        using var zip = new ZipArchive(new MemoryStream(await client.GetByteArrayAsync("/api/export")), ZipArchiveMode.Read);
        return zip.Entries.ToDictionary(e => e.FullName, e =>
        {
            using var content = e.Open();
            var copy = new MemoryStream();
            content.CopyTo(copy);
            return copy.ToArray();
        });
    }

    private static T Read<T>(byte[] json) => ExportFormat.Read<T>(new MemoryStream(json));

    private static async Task<Recording> Seed(Tatl tatl, string title, RecordingState state, int minute, Guid? typeId = null, params string[] files)
    {
        var r = new Recording(Guid.NewGuid(), TenantOf("1"), "a.m4a", "audio/mp4", 5, T0.AddMinutes(minute), T0, title, ["Jan", "Ann"], ["vertimart"], "nl-NL", state,
            state is RecordingState.Failed or RecordingState.BlockedAuth ? "speech-auth" : null, state == RecordingState.Failed ? 0.5 : null, true, typeId,
            state == RecordingState.Done ? T0.AddDays(1) : null);
        await tatl.With<IRecordingRepository, bool>(async repository =>
        {
            await repository.Add(r, default);
            return true;
        });
        foreach (var file in files)
            await tatl.Store.Write(r.Tenant, r.Id, file, new MemoryStream(Utf8($"{file} of {title}")), default);
        return r;
    }

    private static async Task<byte[]> SeededExport(Tatl tatl)
    {
        var tenant = TenantOf("1");
        var type = await tatl.With<IOutputTypeRepository, OutputType>(t => t.Add(tenant, "Meeting", "Write it.", default, "Summarizing"));
        var minute = 0;
        foreach (var state in Enum.GetValues<RecordingState>())
            await Seed(tatl, state.ToString(), state, minute++, type.Id, "original.m4a", "audio.wav", "transcript.raw.txt", "transcript.edits.json", "output.md", "output.edited.json", "answers.json");

        var first = await Seed(tatl, "first part", RecordingState.Done, 100, files: ["original.m4a", "audio.wav"]);
        var second = await Seed(tatl, "second part", RecordingState.Done, 101, files: ["original.m4a", "audio.wav"]);
        var joined = await Seed(tatl, "joined", RecordingState.Done, 102, files: ["original.wav", "original.2.wav"]);
        await tatl.Store.Write(tenant, joined.Id, JoinManifest.Name,
            new MemoryStream(JoinManifest.Serialize([new JoinPart(first.Id, 1, 0, 10), new JoinPart(second.Id, 2, 10, 10)])), default);
        await tatl.With<IRecordingJoins, bool>(async joins =>
        {
            await joins.Add(tenant, joined.Id, [first.Id, second.Id], default);
            return true;
        });

        var parts = await Seed(tatl, "parts", RecordingState.Uploaded, 103, files: ["original.m4a", "original.2.m4a"]);
        await tatl.With<IRecordingRepository, bool>(async r =>
        {
            await r.AddPart(tenant, parts.Id, 2, "b.m4a", "audio/mp4", 7, default);
            await r.CompletePart(tenant, parts.Id, 2, default);
            return true;
        });
        await tatl.With<IStepStore, bool>(async steps =>
        {
            foreach (var recording in await tatl.Recordings("1"))
                await steps.Put(tenant, new StepRecord(recording.Id, "transcribe", "fingerprint", "transcript.raw.txt", T0), default);
            return true;
        });
        await tatl.With<IStepSettingsStore, bool>(async s =>
        {
            await s.Save(tenant, new StepSetting(PipelineSteps.Correct, false, "sonnet"), default);
            return true;
        });
        await tatl.With<ISpeechConnectionStore, bool>(async s =>
        {
            await s.Save(tenant, new Uri(Endpoint), "speechKEY-0123456789-Qq7Z", default);
            return true;
        });
        return await (await tatl.As("1")).GetByteArrayAsync("/api/export");
    }

    private static RecordingState Arrived(RecordingState state) => state is RecordingState.Done or RecordingState.Failed or RecordingState.BlockedAuth
        or RecordingState.AwaitingDetails or RecordingState.AwaitingType or RecordingState.AwaitingSpeakers or RecordingState.AwaitingAnswers ? state : RecordingState.Queued;

    private static string Comparable(byte[] json, Dictionary<string, byte[]> export)
    {
        var item = Read<ExportedRecording>(json);
        var type = Read<ExportedTypes>(export[ExportFormat.TypesEntry]).Types.FirstOrDefault(t => t.Id == item.TypeId)?.Name;
        return Encoding.UTF8.GetString(ExportFormat.Write(item with { State = Arrived(item.State), TypeId = null })) + type;
    }

    [Fact]
    public async Task An_export_gives_the_same_recordings_texts_audio_types_and_settings_in_an_empty_Tatl()
    {
        var from = Start();
        var zip = await SeededExport(from);
        var before = await Export(await from.As("1"));
        var to = Start();
        var client = await to.As("2");

        var state = await Import(client, zip);
        var after = await Export(client);

        var total = Enum.GetValues<RecordingState>().Length + 4;
        Assert.Equal(("done", total, total, total, 0), (Text(state, "phase"), Number(state, "total"), Number(state, "done"), Number(state, "added"), Number(state, "alreadyThere")));
        Assert.Empty(state.GetProperty("problems").EnumerateArray());
        Assert.Equal(Endpoint, Text(state, "speechEndpoint"));
        Assert.True(state.GetProperty("speechKeyMissing").GetBoolean());
        Assert.True(state.GetProperty("claudeTokenMissing").GetBoolean());
        Assert.Equal(before.Keys.Order(), after.Keys.Order());
        foreach (var (name, content) in before)
        {
            if (name.EndsWith("recording.json", StringComparison.Ordinal)) Assert.Equal(Comparable(content, before), Comparable(after[name], after));
            else if (name.StartsWith("items/", StringComparison.Ordinal) || name == ExportFormat.StepsEntry) Assert.Equal(content, after[name]);
        }

        static IEnumerable<(string, string, string?)> Types(Dictionary<string, byte[]> export) =>
            Read<ExportedTypes>(export[ExportFormat.TypesEntry]).Types.Select(t => (t.Name, t.Instructions, t.StatusLine));
        Assert.Equal(Types(before), Types(after));
        var joined = (await to.Recordings("2")).Single(r => r.Title == "joined");
        Assert.Equal(2, (await to.With<IRecordingJoins, IReadOnlyList<Guid>>(j => j.PartsOf(TenantOf("2"), joined.Id, default))).Count);
        var queued = await to.With<TatlDbContext, List<Guid>>(db => db.PipelineJobs.Select(j => j.RecordingId).ToListAsync());
        Assert.Equal((await to.Recordings("2")).Where(r => r.State == RecordingState.Queued).Select(r => r.Id).Order(), queued.Order());
        Assert.Single(to.ImportFiles());
        output.WriteLine($"round trip: {state}");
        output.WriteLine($"entries before {before.Count}, after {after.Count}; recordings {total}; queued jobs {queued.Count}");

        var again = await Import(client, zip);

        Assert.Equal(("done", 0, total), (Text(again, "phase"), Number(again, "added"), Number(again, "alreadyThere")));
        Assert.Equal(total, (await to.Recordings("2")).Count);
        Assert.Single(await to.With<IOutputTypeRepository, IReadOnlyList<OutputType>>(t => t.List(TenantOf("2"), default)));
        output.WriteLine($"second import: {again}");
    }

    [Fact]
    public async Task An_import_in_a_new_Tatl_keeps_the_own_Meeting_type_and_a_new_upload_gets_it()
    {
        var from = Start();
        var meeting = Assert.Single((await (await from.As("1")).GetFromJsonAsync<JsonElement>("/api/types")).EnumerateArray());
        (await (await from.As("1")).PutAsJsonAsync($"/api/types/{meeting.GetProperty("id").GetString()}",
            new { name = "Meeting", instructions = "My own notes.", statusLine = "Noting" })).EnsureSuccessStatusCode();
        var zip = await (await from.As("1")).GetByteArrayAsync("/api/export");
        var to = Start();
        var client = await to.As("2");
        var seeded = Assert.Single((await client.GetFromJsonAsync<JsonElement>("/api/types")).EnumerateArray());
        output.WriteLine($"types before: {seeded}");

        await Import(client, zip);

        var type = Assert.Single((await client.GetFromJsonAsync<JsonElement>("/api/types")).EnumerateArray());
        output.WriteLine($"types after: {type}");
        Assert.Equal(seeded.GetProperty("id").GetString(), Text(type, "id"));
        Assert.Equal(("Meeting", "My own notes.", "Noting"), (Text(type, "name"), Text(type, "instructions"), Text(type, "statusLine")));
        using var create = new HttpRequestMessage(HttpMethod.Post, "/api/uploads");
        create.Headers.Add("Tus-Resumable", "1.0.0");
        create.Headers.Add("Upload-Length", "3");
        var created = await client.SendAsync(create);
        using var send = new HttpRequestMessage(HttpMethod.Patch, created.Headers.Location) { Content = new ByteArrayContent([1, 2, 3]) };
        send.Headers.Add("Tus-Resumable", "1.0.0");
        send.Headers.Add("Upload-Offset", "0");
        send.Content.Headers.ContentType = new("application/offset+octet-stream");
        (await client.SendAsync(send)).EnsureSuccessStatusCode();
        Assert.Equal(seeded.GetProperty("id").GetGuid(), Assert.Single(await to.Recordings("2")).TypeId);
    }

    [Fact]
    public async Task A_join_keeps_its_parts_when_the_ids_are_taken_by_another_person()
    {
        var tatl = Start();
        var zip = await SeededExport(tatl);

        var state = await Import(await tatl.As("2"), zip);

        Assert.Equal("done", Text(state, "phase"));
        var mine = await tatl.Recordings("2");
        var joined = mine.Single(r => r.Title == "joined");
        var parts = await tatl.With<IRecordingJoins, IReadOnlyList<Guid>>(j => j.PartsOf(TenantOf("2"), joined.Id, default));
        Assert.Equal(mine.Where(r => r.Title.EndsWith(" part", StringComparison.Ordinal)).Select(r => r.Id), parts);
        await using var manifest = (await tatl.Store.OpenRead(TenantOf("2"), joined.Id, JoinManifest.Name, default))!;
        var copy = new MemoryStream();
        await manifest.CopyToAsync(copy);
        Assert.Equal(parts, JoinManifest.Parse(copy.ToArray()).Select(p => p.RecordingId));
    }

    private static Task<IReadOnlySet<Guid>> Hidden(Tatl tatl, string user) =>
        tatl.With<IRecordingJoins, IReadOnlySet<Guid>>(j => j.AllParts(TenantOf(user), default));

    private static ExportedRecording Joined(ExportedRecording item, params ExportedRecording[] parts) =>
        item with { JoinedFrom = [.. parts.Select(p => p.Id)] };

    private void NoJoin(string what, JsonElement state, IReadOnlySet<Guid> hidden)
    {
        Assert.Equal("done", Text(state, "phase"));
        Assert.Empty(state.GetProperty("problems").EnumerateArray());
        Assert.Empty(hidden);
        output.WriteLine($"{what}: added {Number(state, "added")}, already there {Number(state, "alreadyThere")}, hidden parts {hidden.Count}");
    }

    [Theory]
    [InlineData("three that are there")]
    [InlineData("new joined, parts that are there")]
    [InlineData("joined that is there, new parts")]
    [InlineData("one part that is there")]
    [InlineData("missing part")]
    public async Task No_join_is_made_unless_the_import_added_all_of_it(string kind)
    {
        var (whole, a, b) = (Two("whole"), Two("a"), Two("b"));
        ExportedRecording[] there = kind switch
        {
            "three that are there" => [whole, a, b],
            "new joined, parts that are there" => [a, b],
            "joined that is there, new parts" => [whole],
            "one part that is there" => [a],
            _ => [],
        };
        ExportedRecording[] file = kind == "missing part" ? [a, Joined(whole, a, b)] : [a, b, Joined(whole, a, b)];
        var tatl = Start();
        var client = await tatl.As("1");
        if (there.Length > 0) await Import(client, Zip(Entries(there)));

        var state = await Import(client, Zip(Entries(file)));

        NoJoin(kind, state, await Hidden(tatl, "1"));
        Assert.Equal(there.Union(file).Select(r => r.Id).Distinct().Count(), (await tatl.Recordings("1")).Count);
    }

    [Fact]
    public async Task A_join_that_the_person_removed_does_not_come_back_with_the_old_file()
    {
        var (a, b) = (Two("a"), Two("b"));
        var whole = Joined(Two("whole"), a, b);
        var zip = Zip(Entries(a, b, whole));
        var tatl = Start();
        var client = await tatl.As("1");
        await Import(client, zip);
        Assert.Equal(2, (await Hidden(tatl, "1")).Count);
        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync($"/api/recordings/{whole.Id}")).StatusCode);

        var state = await Import(client, zip);

        NoJoin("removed join, old file again", state, await Hidden(tatl, "1"));
        Assert.Equal((1, 2), (Number(state, "added"), Number(state, "alreadyThere")));
    }

    private sealed class StopsAfterAdd(IImportStore store, Guid stopAt, TaskCompletionSource stopped) : IImportStore
    {
        public Task<Guid> TargetId(TenantId tenant, Guid source, CancellationToken ct) => store.TargetId(tenant, source, ct);
        public Task<IReadOnlyDictionary<Guid, Guid>> AddTypes(TenantId tenant, IReadOnlyList<ExportedType> types, TypeSeed seed, CancellationToken ct) => store.AddTypes(tenant, types, seed, ct);
        public Task<int> AddStepSettings(TenantId tenant, IReadOnlyList<StepSetting> settings, CancellationToken ct) => store.AddStepSettings(tenant, settings, ct);
        public Task Join(TenantId tenant, Guid joinedId, IReadOnlyList<Guid> partIds, CancellationToken ct) => store.Join(tenant, joinedId, partIds, ct);

        public async Task<ImportOutcome> Add(TenantId tenant, Guid id, ExportedRecording recording, IReadOnlyDictionary<Guid, Guid> types, CancellationToken ct)
        {
            var outcome = await store.Add(tenant, id, recording, types, ct);
            if (id != stopAt) return outcome;
            stopped.TrySetResult();
            await Task.Delay(Timeout.Infinite, ct);
            return outcome;
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_whole_new_join_is_linked_after_a_restart_halfway(bool stateWithoutAddedIds)
    {
        var (a, b) = (Two("a"), Two("b"));
        var whole = Joined(Two("whole"), a, b);
        var stopped = new TaskCompletionSource();
        var first = Start(services: s => s.AddScoped<IImportStore>(p =>
            new StopsAfterAdd(new PostgresImport(p.GetRequiredService<TatlDbContext>()), b.Id, stopped)));
        await Upload(await first.As("1"), Zip(Entries(a, b, whole)));
        await stopped.Task.WaitAsync(TimeSpan.FromSeconds(30));
        first.Host.Dispose();
        if (stateWithoutAddedIds)
        {
            var path = Directory.GetFiles(Path.Combine(first.Root, ".imports"), "*.state").Single();
            var json = JsonNode.Parse(await File.ReadAllTextAsync(path))!.AsObject();
            Assert.True(json.Remove("AddedIds"));
            await File.WriteAllTextAsync(path, json.ToJsonString());
        }

        var second = Start(first.Database, first.Root);
        var state = await Finished(await second.As("1"));

        Assert.Equal(("done", 3, 3), (Text(state, "phase"), Number(state, "done"), Number(state, "added")));
        Assert.Empty(state.GetProperty("problems").EnumerateArray());
        var parts = await second.With<IRecordingJoins, IReadOnlyList<Guid>>(j => j.PartsOf(TenantOf("1"), whole.Id, default));
        // A state from before this rule does not say what the import added, so the safe answer is no link.
        Assert.Equal(stateWithoutAddedIds ? [] : [a.Id, b.Id], parts);
        output.WriteLine($"restart halfway, state without added ids {stateWithoutAddedIds}: added {Number(state, "added")}, linked parts {parts.Count}");
    }

    [Fact]
    public async Task A_finished_step_does_not_run_again_after_the_import()
    {
        var from = Start();
        var wav = Utf8("the audio");
        var r = await Seed(from, "busy", RecordingState.Correcting, 0);
        await from.Store.Write(r.Tenant, r.Id, "audio.wav", new MemoryStream(wav), default);
        await from.Store.Write(r.Tenant, r.Id, "transcript.raw.txt", new MemoryStream(Utf8("words")), default);
        var fingerprint = await TranscribeStep.ComputeFingerprint(new MemoryStream(wav), r.Locales, default);
        await from.With<IStepStore, bool>(async s =>
        {
            await s.Put(r.Tenant, new StepRecord(r.Id, "transcribe", fingerprint, "transcript.raw.txt", T0), default);
            return true;
        });
        var zip = await (await from.As("1")).GetByteArrayAsync("/api/export");
        var to = Start();

        await Import(await to.As("2"), zip);

        var imported = Assert.Single(await to.Recordings("2"));
        using var scope = to.Host.Services.CreateScope();
        var recordings = scope.ServiceProvider.GetRequiredService<IRecordingRepository>();
        var step = new TranscribeStep(scope.ServiceProvider.GetRequiredService<ISpeechConnectionStore>(), new NoAzure());
        await new PipelineRunner([step], scope.ServiceProvider.GetRequiredService<IStepStore>(), to.Store, recordings).Run(imported, default);
        Assert.Equal(RecordingState.Done, (await recordings.Get(imported.Tenant, imported.Id, default))!.State);
    }

    [Fact]
    public async Task An_import_goes_on_after_a_restart_without_doubles_or_loose_files()
    {
        var zip = Zip(Entries(Two("one"), Two("two"), Two("three"), Two("four")));
        var first = Start();
        var blocked = new TaskCompletionSource<Guid>();
        var writes = 0;
        first.Store.OnWrite = async (id, _, ct) =>
        {
            if (++writes < 6) return;
            blocked.TrySetResult(id);
            await Task.Delay(Timeout.Infinite, ct);
        };
        var client = await first.As("1");
        await Upload(client, zip);
        var half = await blocked.Task.WaitAsync(TimeSpan.FromSeconds(30));
        var state = await Get(client);
        Assert.Equal(("reading", 2, 4), (Text(state, "phase"), Number(state, "done"), Number(state, "total")));
        first.Host.Dispose();
        var loose = Directory.CreateDirectory(Path.Combine(first.Root, "github", "1", half.ToString("N"))).FullName;
        await File.WriteAllTextAsync(Path.Combine(loose, "original.m4a.tmp"), "half");

        var second = Start(first.Database, first.Root);
        var end = await Finished(await second.As("1"));

        Assert.Equal(("done", 4, 4, 0), (Text(end, "phase"), Number(end, "done"), Number(end, "added"), Number(end, "alreadyThere")));
        var stored = await second.Recordings("1");
        Assert.Equal(4, stored.Count);
        Assert.Equal(stored.Select(r => r.Id.ToString("N")).Order(), second.RecordingFolders("1"));
        Assert.Equal(8, Directory.GetFiles(Path.Combine(second.Root, "github"), "*", SearchOption.AllDirectories).Length);
        Assert.Single(second.ImportFiles());
    }

    public static TheoryData<string, string> Refusals => new()
    {
        { "not a zip", "not-a-zip" },
        { "no manifest", "no-manifest" },
        { "newer manifest", "newer-format" },
        { "newer item", "newer-format" },
        { "damaged manifest", "damaged" },
        { "damaged settings", "damaged" },
        { "unknown name", "unknown-file" },
        { "unknown folder", "unknown-file" },
        { "dot dot", "bad-path" },
        { "backslash", "bad-path" },
        { "twice", "duplicate-file" },
        { "link", "link" },
        { "says 1 KB, unpacks to more", "content-mismatch" },
        { "stored with more bytes", "content-mismatch" },
        { "large json", "json-too-large" },
        { "large join of the second item", "json-too-large" },
        { "nul in type name", "value-over-limit" },
        { "long title", "value-over-limit" },
        { "long tag", "value-over-limit" },
        { "long person", "value-over-limit" },
        { "bad locale", "value-over-limit" },
        { "too many people", "value-over-limit" },
    };

    private static byte[] Hostile(string kind)
    {
        var good = Two("good");
        var entries = Entries(good);
        byte[] With(string name, byte[] content) => Zip(entries.Append(new(name, content)));
        byte[] Replaced(string name, string content)
        {
            entries[name] = Utf8(content);
            return Zip(entries);
        }

        byte[] Value(ExportedRecording bad) => Zip(Entries(Two("first"), bad));
        return kind switch
        {
            "not a zip" => Utf8("this is no zip file at all"),
            "no manifest" => Zip(entries.Where(e => e.Key != ExportFormat.ManifestEntry)),
            "newer manifest" => Replaced(ExportFormat.ManifestEntry, """{"format":2}"""),
            "newer item" => Replaced("items/good/recording.json", """{"format":2}"""),
            "damaged manifest" => Replaced(ExportFormat.ManifestEntry, "{"),
            "damaged settings" => With(ExportFormat.TypesEntry, Utf8("[]")),
            "unknown name" => With("items/good/run.sh", [1]),
            "unknown folder" => With("elsewhere/output.md", [1]),
            "dot dot" => With("items/../../output.md", [1]),
            "backslash" => With("items\\good\\output.md", [1]),
            "twice" => With("items/good/output.md", [1]),
            "link" => Zip(entries, each: e => { if (e.Name == "output.md") e.ExternalAttributes = unchecked((int)0xA1FF0000); }),
            "says 1 KB, unpacks to more" => SaysSize(With("items/good/audio.wav", new byte[64 * 1024 * 1024]), 64 * 1024 * 1024, 1024),
            "stored with more bytes" => SaysSize(Zip(entries.Append(new("items/good/audio.wav", new byte[70_001])), CompressionLevel.NoCompression), 70_001, 1024)[..],
            "large json" => With(ExportFormat.TypesEntry, Utf8(new string(' ', 5 * 1024 * 1024 + 1))),
            "large join of the second item" => Zip(Entries(Two("first"), Two("x")).Append(new("items/x/join.json", new byte[5 * 1024 * 1024 + 1]))),
            "nul in type name" => With(ExportFormat.TypesEntry, ExportFormat.Write(new ExportedTypes(ExportFormat.Current, [new ExportedType(Guid.NewGuid(), "a\0b", "Write it.", null, T0)]))),
            "long title" => Value(Two("x") with { Title = new string('t', 201) }),
            "long tag" => Value(Two("x") with { Tags = [new string('t', 51)] }),
            "long person" => Value(Two("x") with { Attendees = [new string('p', 51)] }),
            "bad locale" => Value(Two("x") with { Locales = "dutch" }),
            "too many people" => Value(Two("x") with { Attendees = [.. Enumerable.Range(0, 31).Select(i => $"p{i}")] }),
            _ => throw new ArgumentOutOfRangeException(nameof(kind)),
        };
    }

    [Theory]
    [MemberData(nameof(Refusals))]
    public async Task A_damaged_or_hostile_file_is_refused_and_leaves_nothing(string kind, string reason)
    {
        var tatl = Start();

        var state = await Import(await tatl.As("1"), Hostile(kind));

        Assert.Equal(("refused", reason, 0), (Text(state, "phase"), Text(state, "reason"), Number(state, "added")));
        for (var i = 0; i < 100 && tatl.ImportFiles().Length > 1; i++) await Task.Delay(50);
        Assert.EndsWith(".state", Assert.Single(tatl.ImportFiles()));
        Assert.Empty(await tatl.Recordings("1"));
        Assert.Empty(tatl.RecordingFolders("1"));
        Assert.Empty(await tatl.With<IOutputTypeRepository, IReadOnlyList<OutputType>>(t => t.List(TenantOf("1"), default)));
        output.WriteLine($"{kind,-28} -> {Text(state, "phase")} {Text(state, "reason")}");
    }

    [Theory]
    [InlineData("hash", "hash-mismatch")]
    [InlineData("size", "hash-mismatch")]
    [InlineData("missing", "missing-file")]
    [InlineData("description", "damaged")]
    [InlineData("no description", "damaged")]
    [InlineData("path in name", "bad-value")]
    [InlineData("unknown step", "bad-value")]
    [InlineData("nul in title", "bad-value")]
    [InlineData("damaged join", "damaged")]
    [InlineData("empty join part", "damaged")]
    public async Task A_damaged_item_is_not_added_and_the_other_ones_are(string kind, string reason)
    {
        var bad = Two("bad");
        bad = kind switch
        {
            "hash" => bad with { Files = [bad.Files[0], bad.Files[1] with { Sha256 = new string('0', 64) }] },
            "size" => bad with { Files = [bad.Files[0], bad.Files[1] with { Size = 2 }] },
            "missing" => bad with { Files = [bad.Files[0], bad.Files[1], new ExportedFile("summary.md", 1, "00")] },
            "path in name" => bad with { FileName = "../../x.m4a" },
            "unknown step" => bad with { Steps = [new ExportedStep("run", "f", "output.md", T0)] },
            "nul in title" => bad with { Title = "a\0b" },
            "damaged join" => bad with { Files = [.. bad.Files, new ExportedFile(JoinManifest.Name, 1, Sha(Utf8("{")))] },
            "empty join part" => bad with { Files = [.. bad.Files, new ExportedFile(JoinManifest.Name, 16, Sha(Utf8("{\"parts\":[null]}")))] },
            _ => bad,
        };
        var entries = Entries(Two("before"));
        entries[ExportFormat.ManifestEntry] = ExportFormat.Write(new ExportManifest(ExportFormat.Current, "dev", T0, 3, 0));
        entries["items/bad/original.m4a"] = Utf8("bad audio");
        entries["items/bad/output.md"] = Utf8("bad text");
        entries["items/bad/join.json"] = Utf8(kind == "empty join part" ? "{\"parts\":[null]}" : "{");
        if (kind != "no description") entries["items/bad/recording.json"] = kind == "description" ? Utf8("{\"format\":1}") : ExportFormat.Write(bad);
        foreach (var (name, content) in Entries(Two("after")))
            if (name.StartsWith(ExportFormat.ItemsFolder, StringComparison.Ordinal)) entries.Add(name, content);
        var tatl = Start();

        var state = await Import(await tatl.As("1"), Zip(entries));

        Assert.Equal(("done", 3, 3, 2), (Text(state, "phase"), Number(state, "total"), Number(state, "done"), Number(state, "added")));
        var problem = Assert.Single(state.GetProperty("problems").EnumerateArray());
        Assert.Equal(("bad", reason), (Text(problem, "folder"), Text(problem, "reason")));
        var stored = await tatl.Recordings("1");
        Assert.Equal(["after", "before"], stored.Select(r => r.Title).Order());
        Assert.Equal(stored.Select(r => r.Id.ToString("N")).Order(), tatl.RecordingFolders("1"));
    }

    [Fact]
    public async Task A_disk_that_is_full_halfway_gives_a_reason_and_no_half_recording()
    {
        var tatl = Start();
        var writes = 0;
        tatl.Store.OnWrite = (_, _, _) =>
        {
            if (++writes == 4) tatl.Space.Free = 0;
            return Task.CompletedTask;
        };

        var state = await Import(await tatl.As("1"), Zip(Entries(Two("one"), Two("two"), Two("three"))));

        Assert.Equal(("refused", "disk-full", 1), (Text(state, "phase"), Text(state, "reason"), Number(state, "added")));
        var stored = Assert.Single(await tatl.Recordings("1"));
        Assert.Equal([stored.Id.ToString("N")], tatl.RecordingFolders("1"));
        output.WriteLine($"disk full halfway -> {state}");
    }

    [Fact]
    public async Task A_write_that_finds_no_space_is_disk_full()
    {
        var tatl = Start();
        tatl.Store.OnWrite = (_, _, _) => throw new IOException("No space left on device", 28);

        var state = await Import(await tatl.As("1"), Zip(Entries(Two("one"))));

        Assert.Equal(("refused", "disk-full"), (Text(state, "phase"), Text(state, "reason")));
        Assert.Empty(tatl.RecordingFolders("1"));
    }

    [Fact]
    public async Task A_database_that_stays_down_ends_in_a_refusal_with_the_reason_failed()
    {
        var tatl = Start(services: s => s.AddScoped<IImportStore, BrokenImport>());

        var state = await Import(await tatl.As("1"), Zip(Entries(Two("one"))));

        Assert.Equal(("refused", "failed"), (Text(state, "phase"), Text(state, "reason")));
    }

    [Fact]
    public async Task A_database_that_goes_down_after_a_file_write_leaves_no_loose_files_when_it_is_back()
    {
        var database = databases.New();
        var tatl = Start(database);
        var down = 0;
        tatl.Store.OnWrite = async (_, _, _) =>
        {
            if (Interlocked.Exchange(ref down, 1) == 0) await databases.Reachable(database, false);
        };
        var client = await tatl.As("1");
        await Upload(client, Zip(Entries(Two("one"))));
        string State() => File.ReadAllText(Directory.GetFiles(Path.Combine(tatl.Root, ".imports"), "*.state").Single());

        await Until(() => State().Contains("\"refused\"", StringComparison.Ordinal));
        Assert.Contains("\"failed\"", State());
        Assert.Single(tatl.RecordingFolders("1"));

        await databases.Reachable(database, true);

        await Until(() => tatl.RecordingFolders("1").Length == 0 && tatl.ImportFiles().Length == 1);
        var state = await Finished(client);
        Assert.Equal(("refused", "failed", 0), (Text(state, "phase"), Text(state, "reason"), Number(state, "added")));
        Assert.Empty(await tatl.Recordings("1"));
    }

    [Fact]
    public async Task Short_faults_with_progress_between_them_do_not_refuse_the_import()
    {
        var tatl = Start();
        var writes = 0;
        tatl.Store.OnWrite = (_, _, _) => ++writes is 3 or 6 or 9 ? throw new InvalidOperationException("A short fault.") : Task.CompletedTask;

        var state = await Import(await tatl.As("1"), Zip(Entries(Two("one"), Two("two"), Two("three"), Two("four"))));

        Assert.Equal(("done", 4, 4), (Text(state, "phase"), Number(state, "done"), Number(state, "added")));
    }

    [Fact]
    public async Task A_tag_with_upper_case_is_imported()
    {
        var tatl = Start();

        var state = await Import(await tatl.As("1"), Zip(Entries(Two("one") with { Tags = ["Team"] })));

        Assert.Equal(("done", 1), (Text(state, "phase"), Number(state, "added")));
    }

    private Tatl StartHooked(HookedFiles files) =>
        Start(services: s => s.AddSingleton<IUploadFiles>(files), settings: new() { ["Import:SweepInterval"] = "01:00:00" });

    private static void Wait(Func<bool> met) => Assert.True(SpinWait.SpinUntil(met, TimeSpan.FromSeconds(30)));

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_stop_and_the_sweep_that_remove_the_same_upload_both_succeed_and_the_next_import_starts_at_once(bool sweepRemovesFirst)
    {
        var files = new HookedFiles();
        var tatl = StartHooked(files);
        var blocked = new TaskCompletionSource();
        tatl.Store.OnWrite = async (_, _, ct) =>
        {
            blocked.TrySetResult();
            await Task.Delay(Timeout.Infinite, ct);
        };
        var client = await tatl.As("1");
        await Upload(client, Zip(Entries(Two("one"))));
        await blocked.Task.WaitAsync(TimeSpan.FromSeconds(30));
        var listed = new TaskCompletionSource();
        int stops = 0, sweeps = 0;
        files.OnList = (pattern, list) =>
        {
            if (pattern != "*.owner") return list();
            var sweep = Environment.StackTrace.Contains(nameof(Imports.DeleteLeftovers), StringComparison.Ordinal);
            if (Interlocked.Increment(ref sweep ? ref sweeps : ref stops) > 1) return list();
            var readsLate = sweep != sweepRemovesFirst;
            if (!readsLate) Wait(() => listed.Task.IsCompleted);
            var names = list();
            if (readsLate)
            {
                Assert.NotEmpty(names);
                listed.SetResult();
                // Only these files: the next upload can put its own there before this looks.
                Wait(() => !names.Any(File.Exists));
            }

            return names;
        };

        var stopped = await client.DeleteAsync("/api/import");

        Assert.Equal(HttpStatusCode.NoContent, stopped.StatusCode);
        Assert.True(listed.Task.IsCompleted);
        Assert.Empty(tatl.ImportFiles());
        tatl.Store.OnWrite = null;
        await Upload(client, Zip(Entries(Two("two"))));
        Assert.Equal("done", Text(await Finished(client), "phase"));
    }

    [Fact]
    public async Task A_loose_file_that_goes_away_between_the_list_and_the_read_does_not_delay_the_next_import()
    {
        var files = new HookedFiles();
        var tatl = StartHooked(files);
        var client = await tatl.As("1");
        var loose = Path.Combine(tatl.Root, ".imports", $"{new string('0', 32)}.{Guid.NewGuid():N}.loose");
        var met = new TaskCompletionSource();
        files.OnList = (pattern, list) =>
        {
            var names = list();
            if (pattern == "*.loose" && names.Contains(loose))
            {
                File.Delete(loose);
                met.TrySetResult();
            }

            return names;
        };
        Directory.CreateDirectory(Path.GetDirectoryName(loose)!);
        await File.WriteAllTextAsync(loose, "github:1");

        await Upload(client, Zip(Entries(Two("one"))));
        await met.Task.WaitAsync(TimeSpan.FromSeconds(30));
        Assert.Equal("done", Text(await Finished(client), "phase"));
        await Upload(client, Zip(Entries(Two("two"))));

        Assert.Equal("done", Text(await Finished(client), "phase"));
    }

    [Fact]
    public async Task An_upload_that_goes_away_while_its_progress_is_read_leaves_no_import()
    {
        var files = new HookedFiles();
        var tatl = StartHooked(files);
        var client = await tatl.As("1");
        await Create(client, 10);
        files.OnProgress = id => File.Delete(Path.Combine(tatl.Root, ".imports", id));

        var answer = await client.GetAsync("/api/import");

        Assert.Equal(HttpStatusCode.NotFound, answer.StatusCode);
        files.OnProgress = null;
        Assert.Equal(HttpStatusCode.Created, (await Create(client, 10)).StatusCode);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task A_recording_upload_that_goes_away_does_not_fail_the_upload_sweep_or_the_clear(bool clear)
    {
        var files = new HookedFiles();
        var tatl = StartHooked(files);
        var client = await tatl.As("1");
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Tus-Resumable", "1.0.0");
        request.Headers.Add("Upload-Length", "10");
        Assert.Equal(HttpStatusCode.Created, (await client.SendAsync(request)).StatusCode);
        var tus = Path.Combine(tatl.Root, ".tus");
        var met = false;
        files.OnList = (_, list) =>
        {
            var names = list();
            if (names.Length > 0 && Path.GetDirectoryName(names[0]) == tus)
            {
                foreach (var file in Directory.GetFiles(tus)) File.Delete(file);
                met = true;
            }

            return names;
        };

        if (clear) await tatl.With<UserDataCleaner, bool>(async c => { await c.Clear(TenantOf("1"), default); return true; });
        else await tatl.Host.Services.GetRequiredService<UploadSweeper>().Sweep(default);

        Assert.True(met);
        Assert.Empty(Directory.GetFiles(tus));
    }

    [Fact]
    public async Task A_read_of_an_owner_file_that_fails_for_another_reason_is_still_an_error()
    {
        var folder = Directory.CreateTempSubdirectory("tatl-owner-");
        try
        {
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => UploadFileRules.ReadIfThere(folder.FullName, default));
            Assert.Null(await UploadFileRules.ReadIfThere(Path.Combine(folder.FullName, "gone.owner"), default));
        }
        finally
        {
            folder.Delete();
        }
    }

    private static async Task Until(Func<bool> met)
    {
        for (var i = 0; i < 600 && !met(); i++) await Task.Delay(50);
        Assert.True(met());
    }

    [Fact]
    public async Task An_upload_that_does_not_fit_or_is_empty_is_refused()
    {
        var tatl = Start(settings: new() { ["Import:DiskReserveBytes"] = "1000" });
        tatl.Space.Free = 1100;
        var client = await tatl.As("1");

        var large = await Create(client, 101);

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, large.StatusCode);
        Assert.Equal("disk-full", await large.Content.ReadAsStringAsync());
        Assert.Equal(HttpStatusCode.BadRequest, (await Create(client, 0)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/import")).StatusCode);
        Assert.Empty(tatl.ImportFiles());
        Assert.Equal(HttpStatusCode.Created, (await Create(client, 100)).StatusCode);
    }

    [Fact]
    public async Task A_person_has_one_import_at_a_time_and_nobody_else_can_see_continue_or_stop_it()
    {
        var tatl = Start();
        var mine = await tatl.As("1");
        var other = await tatl.As("2");
        var zip = Zip(Entries(Two("one")));
        var location = (await Create(mine, zip.Length)).Headers.Location!;

        var second = await Create(mine, 10);

        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Equal("import-running", await second.Content.ReadAsStringAsync());
        Assert.Equal("uploading", Text(await Get(mine), "phase"));
        Assert.Equal(HttpStatusCode.NotFound, (await other.GetAsync("/api/import")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.SendAsync(Patch(location, zip))).StatusCode);
        var head = new HttpRequestMessage(HttpMethod.Head, location);
        head.Headers.Add("Tus-Resumable", "1.0.0");
        Assert.Equal(HttpStatusCode.NotFound, (await other.SendAsync(head)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await other.DeleteAsync("/api/import")).StatusCode);
        Assert.Equal("uploading", Text(await Get(mine), "phase"));
        Assert.Equal(HttpStatusCode.NoContent, (await mine.SendAsync(Patch(location, zip))).StatusCode);
        Assert.Equal("done", Text(await Finished(mine), "phase"));
        Assert.Empty(await tatl.Recordings("2"));
    }

    [Fact]
    public async Task The_upload_sweeper_of_recordings_does_not_see_the_zip()
    {
        var tatl = Start();
        var client = await tatl.As("1");
        var zip = Zip(Entries(Two("one")));
        var location = (await Create(client, zip.Length)).Headers.Location!;

        await tatl.Host.Services.GetRequiredService<UploadSweeper>().Sweep(default);

        Assert.Equal("uploading", Text(await Get(client), "phase"));
        Assert.Empty(Directory.GetFiles(Path.Combine(tatl.Root, ".tus")));
        Assert.Empty(await tatl.Recordings("1"));
        Assert.Equal(HttpStatusCode.NoContent, (await client.SendAsync(Patch(location, zip))).StatusCode);
    }

    [Fact]
    public async Task An_upload_that_expires_is_refused_and_removed()
    {
        var tatl = Start(settings: new() { ["Uploads:Expiration"] = "00:00:01" });
        var client = await tatl.As("1");
        await Create(client, 10);

        var state = await Finished(client);

        Assert.Equal(("refused", "upload-expired"), (Text(state, "phase"), Text(state, "reason")));
        for (var i = 0; i < 600 && tatl.ImportFiles().Length > 1; i++) await Task.Delay(50);
        Assert.EndsWith(".state", Assert.Single(tatl.ImportFiles()));
        Assert.Equal(HttpStatusCode.Created, (await Create(client, 10)).StatusCode);
    }

    [Fact]
    public async Task An_upload_that_the_client_removes_leaves_no_import()
    {
        var tatl = Start();
        var client = await tatl.As("1");
        var location = (await Create(client, 10)).Headers.Location!;
        var remove = new HttpRequestMessage(HttpMethod.Delete, location);
        remove.Headers.Add("Tus-Resumable", "1.0.0");

        Assert.Equal(HttpStatusCode.NoContent, (await client.SendAsync(remove)).StatusCode);

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/import")).StatusCode);
        Assert.Equal(HttpStatusCode.Created, (await Create(client, 10)).StatusCode);
    }

    [Fact]
    public async Task Stop_keeps_what_is_added_and_removes_the_rest()
    {
        var tatl = Start();
        var blocked = new TaskCompletionSource();
        var writes = 0;
        tatl.Store.OnWrite = async (_, _, ct) =>
        {
            if (++writes < 4) return;
            blocked.TrySetResult();
            await Task.Delay(Timeout.Infinite, ct);
        };
        var client = await tatl.As("1");
        await Upload(client, Zip(Entries(Two("one"), Two("two"), Two("three"))));
        await blocked.Task.WaitAsync(TimeSpan.FromSeconds(30));

        Assert.Equal(HttpStatusCode.NoContent, (await client.DeleteAsync("/api/import")).StatusCode);

        Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync("/api/import")).StatusCode);
        var stored = Assert.Single(await tatl.Recordings("1"));
        Assert.Equal([stored.Id.ToString("N")], tatl.RecordingFolders("1"));
        Assert.Empty(tatl.ImportFiles());
    }

    [Fact]
    public async Task The_clear_of_a_person_stops_the_import_and_removes_the_zip_and_the_state()
    {
        var tatl = Start(settings: new() { ["Auth:AllowedUsers"] = "github:1" });
        await tatl.With<IUserStore, bool>(async users =>
        {
            await users.Add(new AppUser("github", "2", "login2", null, UserRole.User, UserStatus.Active, DateTimeOffset.UnixEpoch), default);
            return true;
        });
        await tatl.Host.Services.GetRequiredService<UserAccess>().Reload(default);
        var blocked = new TaskCompletionSource();
        tatl.Store.OnWrite = async (_, _, ct) =>
        {
            blocked.TrySetResult();
            await Task.Delay(Timeout.Infinite, ct);
        };
        await Upload(await tatl.As("2"), Zip(Entries(Two("one"), Two("two"))));
        await blocked.Task.WaitAsync(TimeSpan.FromSeconds(30));
        await tatl.With<IUserStore, UserChange>(u => u.SetStatus("github", "2", UserStatus.Blocked, default));
        await tatl.Host.Services.GetRequiredService<UserAccess>().Reload(default);

        var cleared = await (await tatl.As("1")).DeleteAsync("/api/users/github/2/data");

        Assert.Equal(HttpStatusCode.NoContent, cleared.StatusCode);
        Assert.Empty(tatl.ImportFiles());
        Assert.False(Directory.Exists(Path.Combine(tatl.Root, "github", "2")));
        Assert.Empty(await tatl.Recordings("2"));
    }

    [Fact]
    public async Task Signed_out_is_401_and_blocked_is_403()
    {
        var tatl = Start(settings: new() { ["Auth:AllowedUsers"] = "github:1" });
        var anonymous = tatl.Host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        var stranger = await tatl.As("2");

        foreach (var (client, status) in new[] { (anonymous, HttpStatusCode.Unauthorized), (stranger, HttpStatusCode.Forbidden) })
        {
            Assert.Equal(status, (await client.GetAsync("/api/import")).StatusCode);
            Assert.Equal(status, (await client.DeleteAsync("/api/import")).StatusCode);
            Assert.Equal(status, (await Create(client, 10)).StatusCode);
        }
    }
}
