using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Testcontainers.PostgreSql;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;

namespace Tatl.Host.Tests;

/// <summary>The clear of a removed person, with the real database and disk.</summary>
[Trait("Backend", "Postgres")]
public sealed class UserDataCleanerTests(Xunit.Abstractions.ITestOutputHelper output) : IAsyncLifetime
{
    private const string Admin = "1", Leaving = "2", Staying = "3";

    /// <summary>The disk store, which can fail on one delete of a recording folder.</summary>
    private sealed class Flaky(IArtifactStore disk) : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => disk.List(t, id, ct);
        public int FailOnDelete; // 0: never

        public Task DeleteAll(TenantId tenant, Guid recordingId, CancellationToken ct) =>
            FailOnDelete > 0 && --FailOnDelete == 0 ? throw new IOException("The disk failed.") : disk.DeleteAll(tenant, recordingId, ct);

        public Task Write(TenantId tenant, Guid recordingId, string name, Stream content, CancellationToken ct) => disk.Write(tenant, recordingId, name, content, ct);
        public Task<Stream?> OpenRead(TenantId tenant, Guid recordingId, string name, CancellationToken ct) => disk.OpenRead(tenant, recordingId, name, ct);
        public string LocalPath(TenantId tenant, Guid recordingId, string name) => disk.LocalPath(tenant, recordingId, name);
        public string TempPath(TenantId tenant, Guid recordingId, string name) => disk.TempPath(tenant, recordingId, name);
        public Task DeletePrefix(TenantId tenant, Guid recordingId, string prefix, CancellationToken ct) => disk.DeletePrefix(tenant, recordingId, prefix, ct);
    }

    private readonly PostgreSqlContainer postgres = new PostgreSqlBuilder("postgres:17-alpine").Build();
    private readonly string root = Directory.CreateTempSubdirectory("tatl-clear-").FullName;
    private WebApplicationFactory<Program> host = null!;
    private Flaky disk = null!;

    public async Task InitializeAsync()
    {
        await postgres.StartAsync();
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(b => b
            .UseEnvironment("Development")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Auth:AllowedUsers", $"github:{Admin}")
            .UseSetting("Storage:DataRoot", root)
            .UseSetting("ConnectionStrings:Tatl", postgres.GetConnectionString())
            .UseSetting("Database:MigrateOnStart", "true")
            .ConfigureServices(s => s.AddSingleton<IArtifactStore>(sp => disk ??= new Flaky(sp.GetRequiredService<DiskArtifactStore>()))));
        _ = host.Server;
        disk = (Flaky)host.Services.GetRequiredService<IArtifactStore>();
    }

    public async Task DisposeAsync()
    {
        await host.DisposeAsync();
        await postgres.DisposeAsync();
        Directory.Delete(root, recursive: true);
    }

    private async Task<HttpClient> SignedIn(string userId)
    {
        var client = host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync($"/.auth/login/github?userId={userId}&userDetails=login{userId}");
        return client;
    }

    private async Task WithStore(Func<IUserStore, Task> work)
    {
        using var scope = host.Services.CreateScope();
        await work(scope.ServiceProvider.GetRequiredService<IUserStore>());
        await host.Services.GetRequiredService<UserAccess>().Reload(default);
    }

    private Task AddUser(string id) => WithStore(users => users.Add(new AppUser("github", id, "login" + id, null, UserRole.User, UserStatus.Active, DateTimeOffset.UnixEpoch), default));

    private Task Block(string id) => WithStore(users => users.SetStatus("github", id, UserStatus.Blocked, default));

    /// <summary>One row in every table with a tenant, a joined recording with its parts, their files and an unfinished upload.</summary>
    private async Task Seed(string userId)
    {
        var tenant = new TenantId("github", userId);
        var now = DateTimeOffset.UtcNow;
        Guid joined = Guid.NewGuid(), first = Guid.NewGuid(), second = Guid.NewGuid();
        using (var scope = host.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<TatlDbContext>();
            foreach (var id in new[] { joined, first, second })
                db.Recordings.Add(RecordingRow.From(new Recording(id, tenant, "a.m4a", "audio/mp4", 3, now, now, "Title", [], [], "nl-NL", RecordingState.Done, null)));
            db.RecordingJoins.Add(new RecordingJoinRow { JoinedId = joined, PartId = first, Position = 1 });
            db.RecordingJoins.Add(new RecordingJoinRow { JoinedId = joined, PartId = second, Position = 2 });
            db.RecordingParts.Add(new RecordingPartRow { Provider = "github", UserId = userId, RecordingId = joined, Number = 1, Position = 1, FileName = "a.wav", ContentType = "audio/wav", Uploaded = true });
            db.StepRecords.Add(new StepRecordRow { Provider = "github", UserId = userId, RecordingId = joined, Step = "convert", CompletedAt = now });
            db.PipelineJobs.Add(new PipelineJobRow { Id = Guid.NewGuid(), Provider = "github", UserId = userId, RecordingId = joined, EnqueuedAt = now });
            db.SideRequests.Add(new SideRequestRow { Id = Guid.NewGuid(), Provider = "github", UserId = userId, RecordingId = joined, Kind = "clip", Key = "1", EnqueuedAt = now });
            db.SpeechConnections.Add(new SpeechConnectionRow { Provider = "github", UserId = userId, Endpoint = "https://x.cognitiveservices.azure.com/", UpdatedAt = now });
            db.ClaudeConnections.Add(new ClaudeConnectionRow { Provider = "github", UserId = userId, SavedAt = now });
            db.OneDriveConnections.Add(new OneDriveConnectionRow { Provider = "github", UserId = userId, SavedAt = now });
            db.InboxNotes.Add(new InboxNoteRow { Provider = "github", UserId = userId, RecordingId = joined, SavedAt = now });
            db.ConnectionTests.Add(new ConnectionTestRow { Provider = "github", UserId = userId, Service = nameof(ConnectionService.Speech), Status = nameof(ConnectionTestStatus.Passed), RequestedAt = now });
            db.ConnectionTests.Add(new ConnectionTestRow { Provider = "github", UserId = userId, Service = nameof(ConnectionService.Claude), Status = nameof(ConnectionTestStatus.Passed), RequestedAt = now });
            db.OutputTypes.Add(new OutputTypeRow { Provider = "github", UserId = userId, Id = Guid.NewGuid(), Name = "Meeting", UpdatedAt = now });
            db.StepSettings.Add(new StepSettingRow { Provider = "github", UserId = userId, Step = "correct", Model = "haiku" });
            await db.SaveChangesAsync();
        }

        foreach (var id in new[] { joined, first, second })
            await disk.Write(tenant, id, "audio.wav", new MemoryStream([1, 2, 3]), default);

        using var client = await SignedIn(userId);
        using var upload = new HttpRequestMessage(HttpMethod.Post, "/api/uploads");
        upload.Headers.Add("Tus-Resumable", "1.0.0");
        upload.Headers.Add("Upload-Length", "100");
        upload.Content = new ByteArrayContent([]);
        Assert.Equal(HttpStatusCode.Created, (await client.SendAsync(upload)).StatusCode);
    }

    /// <summary>The rows of the person in every table with a tenant (from the EF model), the join rows, the files and the unfinished uploads.</summary>
    private async Task<SortedDictionary<string, int>> Counts(string userId)
    {
        using var scope = host.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<TatlDbContext>();
        var counts = new SortedDictionary<string, int>();
        foreach (var table in db.Model.GetEntityTypes()
            .Where(t => t.GetProperties().Select(p => p.GetColumnName()).Intersect(["provider", "user_id"]).Count() == 2)
            .Select(t => t.GetTableName()!))
        {
            var sql = "SELECT count(*)::int AS \"Value\" FROM " + table + " WHERE provider = 'github' AND user_id = {0}";
            counts[table] = (await db.Database.SqlQueryRaw<int>(sql, userId).ToListAsync())[0];
        }

        // The join rows have no tenant: count all of them that point at a recording of the person.
        counts["recording_joins"] = await db.RecordingJoins.CountAsync(j => db.Recordings.Any(r => r.Id == j.JoinedId && r.UserId == userId));
        var folder = Path.Combine(root, "github", userId);
        counts["(files)"] = Directory.Exists(folder) ? Directory.GetFiles(folder, "*", SearchOption.AllDirectories).Length : 0;
        counts["(uploads)"] = Directory.GetFiles(Path.Combine(root, ".tus"), "*.owner").Count(f => File.ReadAllText(f) == $"github:{userId}");
        return counts;
    }

    private void Print(string title, SortedDictionary<string, int> leaving, SortedDictionary<string, int> staying)
    {
        output.WriteLine($"{title,-22} person {Leaving}   person {Staying}");
        foreach (var (table, count) in leaving) output.WriteLine($"  {table,-20} {count,8} {staying[table],10}");
    }

    private static string Path_(string userId) => $"/api/users/github/{userId}/data";

    private static async Task<string?> Reason(HttpResponseMessage response) =>
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString();

    [Fact]
    public async Task Clear_removes_everything_of_one_person_and_can_run_again_after_a_stop()
    {
        var admin = await SignedIn(Admin);
        await AddUser(Leaving);
        await AddUser(Staying);
        await Seed(Leaving);
        await Seed(Staying);
        var before = await Counts(Leaving);
        var others = await Counts(Staying);
        Print("before", before, others);
        Assert.All(before, c => Assert.True(c.Value > 0, $"No data of the kind {c.Key} is seeded."));
        var joinRows = before["recording_joins"];

        // Not blocked, also not the own account: refused, and nothing changes.
        foreach (var id in new[] { Leaving, Admin })
        {
            var refused = await admin.DeleteAsync(Path_(id));
            Assert.Equal(HttpStatusCode.Conflict, refused.StatusCode);
            Assert.Equal("not-blocked", await Reason(refused));
        }

        Assert.Equal(before, await Counts(Leaving));
        Assert.Equal(HttpStatusCode.Forbidden, (await (await SignedIn(Staying)).DeleteAsync(Path_(Leaving))).StatusCode);
        var unknown = await admin.DeleteAsync(Path_("99"));
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal("not-found", await Reason(unknown));

        await Block(Leaving);

        // The second recording folder cannot be deleted: its rows are gone, the folder and the person stay.
        disk.FailOnDelete = 2;
        Assert.Equal(HttpStatusCode.InternalServerError, (await admin.DeleteAsync(Path_(Leaving))).StatusCode);
        var halfway = await Counts(Leaving);
        Print("stopped halfway", halfway, await Counts(Staying));
        Assert.Equal(1, halfway["users"]);
        Assert.Equal(1, halfway["recordings"]);
        Assert.Equal(2, halfway["(files)"]);

        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync(Path_(Leaving))).StatusCode);

        var after = await Counts(Leaving);
        Print("after", after, await Counts(Staying));
        Assert.All(after, c => Assert.True(c.Value == 0, $"{c.Value} left of the kind {c.Key}."));
        Assert.False(Directory.Exists(Path.Combine(root, "github", Leaving)));
        Assert.Equal(others, await Counts(Staying));
        Assert.Equal(joinRows, others["recording_joins"]);
        using var scope = host.Services.CreateScope();
        Assert.Equal(2, await scope.ServiceProvider.GetRequiredService<TatlDbContext>().RecordingJoins.CountAsync());
        // Only the unfinished upload of the other person is left.
        Assert.Single(Directory.GetFiles(Path.Combine(root, ".tus"), "*.owner"));
    }
}
