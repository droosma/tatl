using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.TestSupport;

namespace Tatl.Host.Tests;

public sealed class MemoryRecordings : IRecordingRepository
{
    public readonly ConcurrentDictionary<Guid, Recording> Items = new();
    public bool FailNextAdd;
    public bool FailNextQueue;
    /// <summary>The cascade of the Postgres foreign keys: called for each deleted recording.</summary>
    public Action<Guid>? Deleted;
    /// <summary>Runs once inside the next Add, to make another request win a race.</summary>
    public Func<Task>? Added;
    public Task Add(Recording recording, CancellationToken ct)
    {
        if (FailNextAdd) { FailNextAdd = false; throw new IOException("disk full"); }
        Items[recording.Id] = recording;
        var added = Added;
        Added = null;
        return added?.Invoke() ?? Task.CompletedTask;
    }
    public Task<Recording?> Get(TenantId tenant, Guid id, CancellationToken ct) =>
        Task.FromResult(Items.TryGetValue(id, out var r) && r.Tenant == tenant ? r : null);
    public Task<IReadOnlyList<Recording>> List(TenantId tenant, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<Recording>>(Items.Values.Where(r => r.Tenant == tenant).ToList());
    public Task<IReadOnlyList<(TenantId Tenant, Guid Id, RecordingState State)>> ListStates(IReadOnlyCollection<TenantId> tenants, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<(TenantId, Guid, RecordingState)>>([.. Items.Values.Where(r => tenants.Contains(r.Tenant)).Select(r => (r.Tenant, r.Id, r.State))]);
    public Task<bool> UpdateMetadata(TenantId tenant, Guid id, RecordingPatch p, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || r.Tenant != tenant) return Task.FromResult(false);
        Items[id] = r with
        {
            RecordedAt = p.ClearRecordedAt ? null : p.RecordedAt ?? r.RecordedAt, Title = p.Title ?? r.Title, Attendees = p.Attendees ?? r.Attendees,
            Tags = p.Tags ?? r.Tags, Locales = p.Locales ?? r.Locales, TypeId = p.ClearTypeId ? null : p.TypeId ?? r.TypeId,
            ProcessedAt = p.Processed is { } m ? (m ? DateTimeOffset.UtcNow : null) : r.ProcessedAt,
        };
        return Task.FromResult(true);
    }
    public Task<bool> SetState(Guid id, RecordingState state, string? reason, double? detail, RecordingState? expected, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || (expected is { } e && r.State != e)) return Task.FromResult(false);
        Items[id] = r with { State = state, FailureReason = reason, FailureDetail = detail, ProcessedAt = state == RecordingState.Done ? null : r.ProcessedAt };
        return Task.FromResult(true);
    }
    public Task<int> RenameLabel(TenantId tenant, LabelKind kind, string from, string to, CancellationToken ct) => Change(tenant, kind, from, to);
    public Task<int> DeleteLabel(TenantId tenant, LabelKind kind, string value, CancellationToken ct) => Change(tenant, kind, value, null);
    private Task<int> Change(TenantId tenant, LabelKind kind, string from, string? to)
    {
        var changed = 0;
        foreach (var r in Items.Values.Where(r => r.Tenant == tenant))
            if (Labels.Replace(kind == LabelKind.Attendee ? r.Attendees : r.Tags, kind, from, to) is { } next)
            {
                Items[r.Id] = kind == LabelKind.Attendee ? r with { Attendees = next } : r with { Tags = next };
                changed++;
            }
        return Task.FromResult(changed);
    }
    public Task<Suggestions> Suggestions(TenantId tenant, CancellationToken ct) =>
        Task.FromResult(Tatl.Core.Suggestions.Of(Items.Values.Where(r => r.Tenant == tenant)));
    public Task<bool> Delete(TenantId tenant, Guid id, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || r.Tenant != tenant || !Items.TryRemove(id, out _)) return Task.FromResult(false);
        PartRows.TryRemove(id, out _);
        Deleted?.Invoke(id);
        return Task.FromResult(true);
    }
    public Task QueueUploaded(Recording recording, CancellationToken ct)
    {
        if (FailNextQueue) { FailNextQueue = false; throw new IOException("database gone"); }
        return Unfinished(recording.Id) ? Task.CompletedTask : SetState(recording.Id, RecordingState.Queued, null, null, null, ct);
    }
    public readonly ConcurrentDictionary<Guid, List<RecordingPart>> PartRows = new();
    private bool Unfinished(Guid id) => PartRows.TryGetValue(id, out var p) && p.Any(x => !x.Uploaded);
    public Task<PartOutcome> AddPart(TenantId tenant, Guid id, int number, string fileName, string contentType, long sizeBytes, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || r.Tenant != tenant) return Task.FromResult(PartOutcome.NotFound);
        if (r.State is not (RecordingState.Uploaded or RecordingState.AwaitingDetails)) return Task.FromResult(PartOutcome.WrongState);
        var parts = PartRows.GetOrAdd(id, _ => [new RecordingPart(1, r.FileName, r.ContentType, r.SizeBytes, 1, true)]);
        if (parts.Any(p => p.Number == number)) return Task.FromResult(PartOutcome.Duplicate);
        parts.Add(new RecordingPart(parts.Count + 1, fileName, contentType, sizeBytes, number, false));
        return Task.FromResult(PartOutcome.Ok);
    }
    public Task CompletePart(TenantId tenant, Guid id, int number, CancellationToken ct)
    {
        var parts = PartRows[id];
        parts[parts.FindIndex(p => p.Number == number)] = parts.Find(p => p.Number == number)! with { Uploaded = true };
        return Task.CompletedTask;
    }
    public Task<PartOutcome> SetPartOrder(TenantId tenant, Guid id, IReadOnlyList<int> numbers, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || r.Tenant != tenant) return Task.FromResult(PartOutcome.NotFound);
        if (r.State is not (RecordingState.Uploaded or RecordingState.AwaitingDetails)) return Task.FromResult(PartOutcome.WrongState);
        if (!PartRows.TryGetValue(id, out var parts)) return Task.FromResult(numbers is [1] ? PartOutcome.Ok : PartOutcome.Mismatch);
        if (numbers.Distinct().Count() != numbers.Count || numbers.Except(parts.Select(p => p.Number)).Any() || parts.Any(p => p.Uploaded && !numbers.Contains(p.Number))) return Task.FromResult(PartOutcome.Mismatch);
        PartRows[id] = [.. parts.Where(p => numbers.Contains(p.Number)).Select(p => p with { Order = numbers.ToList().IndexOf(p.Number) + 1 }).OrderBy(p => p.Order)];
        return Task.FromResult(PartOutcome.Ok);
    }
    public Task<IReadOnlyList<RecordingPart>> Parts(TenantId tenant, Guid id, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<RecordingPart>>(Items.TryGetValue(id, out var r) && r.Tenant == tenant && PartRows.TryGetValue(id, out var p) ? [.. p.OrderBy(x => x.Order)] : []);
    public readonly List<TenantId> Requeued = [];
    public int RequeueCount;
    public Task<int> RequeueForCorrection(TenantId tenant, CancellationToken ct)
    {
        Requeued.Add(tenant);
        return Task.FromResult(RequeueCount);
    }
    public Task<bool?> ConfirmDetails(TenantId tenant, Guid id, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || r.Tenant != tenant) return Task.FromResult<bool?>(null);
        var queue = r.State == RecordingState.AwaitingDetails && !Unfinished(id);
        Items[id] = r with { DetailsConfirmed = true, State = queue ? RecordingState.Queued : r.State };
        return Task.FromResult<bool?>(queue);
    }
    public Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct) => Task.FromResult(0);
    public bool LiveJob;
    public readonly List<Guid> Retried = [];
    public Task<bool> TryMarkQueuedForRetry(TenantId tenant, Guid id, CancellationToken ct)
    {
        if (!Items.TryGetValue(id, out var r) || r.Tenant != tenant) return Task.FromResult(false);
        if (r.State != RecordingState.Failed && LiveJob || Unfinished(id)) return Task.FromResult(false);
        Items[id] = r with { State = RecordingState.Queued, FailureReason = null };
        Retried.Add(id);
        return Task.FromResult(true);
    }
}

[Collection("UsageMetrics")]
public class UploadTests : IDisposable
{
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly TypesApiTests.MemoryTypes types = new();
    private readonly WebApplicationFactory<Program> host;

    public UploadTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.AddSingleton<IOutputTypeRepository>(types);
            }));

    public void Dispose()
    {
        host.Dispose();
        if (Directory.Exists(root)) Directory.Delete(root, true);
    }

    private HttpClient Client() =>
        host.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });

    private static async Task<HttpClient> SignedIn(UploadTests t, string userId)
    {
        var client = t.Client();
        await client.GetAsync($"/.auth/login/github?userId={userId}");
        return client;
    }

    private static HttpRequestMessage Tus(HttpMethod method, string url) =>
        new(method, url) { Headers = { { "Tus-Resumable", "1.0.0" } } };

    private static async Task<string> Create(HttpClient client, int length, string fileName, string? source = null)
    {
        var request = Tus(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Upload-Length", length.ToString());
        request.Headers.Add("Upload-Metadata",
            $"filename {Convert.ToBase64String(Encoding.UTF8.GetBytes(fileName))},filetype {Convert.ToBase64String("audio/mp4"u8.ToArray())}"
            + (source is null ? "" : $",source {Convert.ToBase64String(Encoding.UTF8.GetBytes(source))}"));
        var response = await client.SendAsync(request);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        return response.Headers.Location!.ToString();
    }

    private static Task<HttpResponseMessage> Patch(HttpClient client, string url, byte[] data, int offset, int count)
    {
        var request = Tus(HttpMethod.Patch, url);
        request.Headers.Add("Upload-Offset", offset.ToString());
        request.Content = new ByteArrayContent(data, offset, count);
        request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/offset+octet-stream");
        return client.SendAsync(request);
    }

    private static async Task<long> Offset(HttpClient client, string url) =>
        long.Parse((await client.SendAsync(Tus(HttpMethod.Head, url))).Headers.GetValues("Upload-Offset").Single());

    private static async Task<HttpResponseMessage> CreatePart(HttpClient client, int length, Guid recordingId, int part)
    {
        var request = Tus(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Upload-Length", length.ToString());
        string B(string v) => Convert.ToBase64String(Encoding.UTF8.GetBytes(v));
        request.Headers.Add("Upload-Metadata", $"filename {B("part.m4a")},filetype {B("audio/mp4")},recordingId {B(recordingId.ToString())},part {B(part.ToString())}");
        return await client.SendAsync(request);
    }

    private Recording Seed(RecordingState state, string userId = "1")
    {
        var r = new Recording(Guid.NewGuid(), new TenantId("github", userId), "a 261202_090000.m4a", "audio/mp4", 3, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", state, null, DetailsConfirmed: false);
        recordings.Items[r.Id] = r;
        return r;
    }

    [Fact]
    public async Task A_part_of_a_recording_in_AwaitingDetails_is_stored_and_finishes_the_recording()
    {
        var client = await SignedIn(this, "1");
        var r = Seed(RecordingState.AwaitingDetails);
        var data = Bytes(20);
        var created = await CreatePart(client, data.Length, r.Id, 2);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        Assert.False(recordings.PartRows[r.Id].Single(p => p.Number == 2).Uploaded);
        Assert.False((await client.PostAsync($"/api/recordings/{r.Id}/confirm", null)).StatusCode == HttpStatusCode.Accepted); // waits for the part
        Assert.Equal(RecordingState.AwaitingDetails, recordings.Items[r.Id].State);

        var last = await Patch(client, created.Headers.Location!.ToString(), data, 0, 20);
        Assert.Equal(r.Id, Guid.Parse(last.Headers.GetValues("X-Tatl-Recording").Single()));
        Assert.True(recordings.PartRows[r.Id].Single(p => p.Number == 2).Uploaded);
        Assert.Equal(SHA256.HashData(data), SHA256.HashData(await File.ReadAllBytesAsync(Path.Combine(root, "github", "1", r.Id.ToString("N"), "original.2.m4a"))));
        Assert.Equal(RecordingState.Queued, recordings.Items[r.Id].State);
        Assert.Single(recordings.Items); // no second recording
    }

    [Theory]
    [InlineData(RecordingState.Transcribing, "1", HttpStatusCode.Conflict)]
    [InlineData(RecordingState.Queued, "1", HttpStatusCode.Conflict)]
    [InlineData(RecordingState.AwaitingDetails, "2", HttpStatusCode.NotFound)]
    public async Task A_part_is_refused_after_conversion_starts_or_for_another_tenant(RecordingState state, string owner, HttpStatusCode expected)
    {
        var r = Seed(state, owner);
        var response = await CreatePart(await SignedIn(this, "1"), 5, r.Id, 2);
        Assert.Equal(expected, response.StatusCode);
        Assert.Empty(Directory.GetFiles(Path.Combine(root, ".tus"), "*.owner"));
    }

    [Fact]
    public async Task A_second_upload_of_the_same_part_number_is_409()
    {
        var client = await SignedIn(this, "1");
        var r = Seed(RecordingState.AwaitingDetails);
        Assert.Equal(HttpStatusCode.Created, (await CreatePart(client, 5, r.Id, 2)).StatusCode);
        Assert.Equal(HttpStatusCode.Conflict, (await CreatePart(client, 5, r.Id, 2)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await CreatePart(client, 5, r.Id, 1)).StatusCode);
    }

    [Fact]
    public async Task Put_parts_sets_the_order_and_refuses_a_missing_part()
    {
        var client = await SignedIn(this, "1");
        var r = Seed(RecordingState.AwaitingDetails);
        await CreatePart(client, 5, r.Id, 2);
        await CreatePart(client, 5, r.Id, 3);

        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync($"/api/recordings/{r.Id}/parts", new { parts = new[] { 3, 2 } })).StatusCode); // part 1 is stored
        Assert.Equal(HttpStatusCode.NoContent, (await client.PutAsJsonAsync($"/api/recordings/{r.Id}/parts", new { parts = new[] { 3, 1, 2 } })).StatusCode);
        Assert.Equal([3, 1, 2], (await recordings.Parts(r.Tenant, r.Id, default)).Select(p => p.Number));
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn(this, "2")).PutAsJsonAsync($"/api/recordings/{r.Id}/parts", new { parts = new[] { 3, 1, 2 } })).StatusCode);
        recordings.Items[r.Id] = r with { State = RecordingState.Transcribing };
        Assert.Equal(HttpStatusCode.Conflict, (await client.PutAsJsonAsync($"/api/recordings/{r.Id}/parts", new { parts = new[] { 1, 2, 3 } })).StatusCode);
    }

    private static byte[] Bytes(int length) => RandomNumberGenerator.GetBytes(length);

    [Fact]
    public async Task The_first_file_of_a_join_waits_in_AwaitingDetails_and_is_not_queued()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        var request = Tus(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Upload-Length", "10");
        string B(string v) => Convert.ToBase64String(Encoding.UTF8.GetBytes(v));
        request.Headers.Add("Upload-Metadata", $"filename {B("a.m4a")},filetype {B("audio/mp4")},join {B("1")}");
        var created = await client.SendAsync(request);
        await Patch(client, created.Headers.Location!.ToString(), data, 0, 10);
        Assert.Equal(RecordingState.AwaitingDetails, Assert.Single(recordings.Items.Values).State);
    }

    [Fact]
    public async Task Chunked_upload_creates_an_uploaded_recording_with_the_same_bytes()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(3000);
        var url = await Create(client, data.Length, "Standup 261202_090000.m4a");

        Assert.Equal(HttpStatusCode.NoContent, (await Patch(client, url, data, 0, 1000)).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await Patch(client, url, data, 1000, 1000)).StatusCode);
        var last = await Patch(client, url, data, 2000, 1000);
        Assert.Equal(HttpStatusCode.NotFound, (await client.SendAsync(Tus(HttpMethod.Head, url))).StatusCode); // the finished tus file is gone

        var id = Guid.Parse(last.Headers.GetValues("X-Tatl-Recording").Single());
        var recording = Assert.Single(recordings.Items.Values);
        Assert.Equal(id, recording.Id);
        Assert.Equal(new TenantId("github", "1"), recording.Tenant);
        Assert.Equal(RecordingState.Uploaded, recording.State);
        Assert.Equal(3000, recording.SizeBytes);
        Assert.Equal("audio/mp4", recording.ContentType);
        Assert.Equal("Standup", recording.Title);
        Assert.Equal("nl-NL,en-US", recording.Locales);
        var stored = Path.Combine(root, "github", "1", id.ToString("N"), "original.m4a");
        Assert.Equal(SHA256.HashData(data), SHA256.HashData(await File.ReadAllBytesAsync(stored)));

        var json = await (await client.GetAsync($"/api/recordings/{id}")).Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(id, json.GetProperty("id").GetGuid());
    }

    [Fact]
    public async Task A_finished_upload_is_found_by_its_url_and_only_by_its_owner()
    {
        var owner = await SignedIn(this, "1");
        var data = Bytes(10);
        var url = await Create(owner, data.Length, "a 261202_090000.m4a");
        var id = Guid.Parse((await Patch(owner, url, data, 0, 10)).Headers.GetValues("X-Tatl-Recording").Single());
        var path = "/api/upload-result/" + url.Split('/').Last();

        Assert.Equal(id, (await (await owner.GetAsync(path)).Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetGuid());
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn(this, "2")).GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync("/api/upload-result/unknown")).StatusCode);
    }

    // The requests web/lib/tus-fetch.js sends: only these headers, resume by HEAD, the recording id on the last PATCH.
    [Fact]
    public async Task Upload_with_exactly_the_headers_of_tus_fetch_completes_and_returns_the_recording_id()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(2500);
        var post = Tus(HttpMethod.Post, "/api/uploads");
        post.Headers.Add("Upload-Length", data.Length.ToString());
        post.Headers.Add("Upload-Metadata", $"filename {Convert.ToBase64String("Sync 261202_090000.m4a"u8.ToArray())},filetype {Convert.ToBase64String("audio/mp4"u8.ToArray())},lastModified {Convert.ToBase64String("7"u8.ToArray())}");
        var url = (await client.SendAsync(post)).Headers.Location!.ToString();

        Assert.Equal(HttpStatusCode.NoContent, (await Patch(client, url, data, 0, 1000)).StatusCode);
        var offset = (int)await Offset(client, url);
        Assert.Equal(1000, offset);
        var last = await Patch(client, url, data, offset, data.Length - offset);

        Assert.Equal(HttpStatusCode.NoContent, last.StatusCode);
        Assert.True(recordings.Items.ContainsKey(Guid.Parse(last.Headers.GetValues("X-Tatl-Recording").Single())));
    }

    [Fact]
    public async Task Created_counter_has_the_share_and_file_source()
    {
        using var metrics = new MetricCapture();
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        foreach (var source in new string?[] { "share", "file", null, "other" })
            await Patch(client, await Create(client, data.Length, $"m{source}.m4a", source), data, 0, 10);
        Assert.Equal(1, metrics.Sum("tatl.recordings.created", "source", "share"));
        Assert.Equal(3, metrics.Sum("tatl.recordings.created", "source", "file"));
    }

    [Fact]
    public async Task Upload_prefills_title_and_recorded_at_from_the_file_name()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        var url = await Create(client, data.Length, "Oplevering Kozijnen 261022_140822.m4a");
        await Patch(client, url, data, 0, 10);

        var recording = Assert.Single(recordings.Items.Values);
        Assert.Equal("Oplevering Kozijnen", recording.Title);
        Assert.Equal(new DateTimeOffset(2026, 10, 22, 14, 8, 22, TimeSpan.FromHours(2)), recording.RecordedAt);
    }

    [Fact]
    public async Task Upload_without_a_date_in_the_name_falls_back_to_the_upload_time()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        await Patch(client, await Create(client, data.Length, "call.m4a"), data, 0, 10);

        var recording = Assert.Single(recordings.Items.Values);
        Assert.Equal(recording.UploadedAt, recording.RecordedAt);
    }

    private async Task<Recording> UploadOne(string userId)
    {
        var client = await SignedIn(this, userId);
        var data = Bytes(10);
        await Patch(client, await Create(client, data.Length, "call.m4a"), data, 0, data.Length);
        return recordings.Items.Values.Single(r => r.Tenant.UserId == userId);
    }

    [Fact]
    public async Task An_upload_gets_the_only_type_of_the_tenant_and_ignores_types_of_others()
    {
        await types.Add(new TenantId("github", "2"), "Other", "x", default);
        var mine = await types.Add(new TenantId("github", "1"), "Notes", "x", default);
        Assert.Equal(mine.Id, (await UploadOne("1")).TypeId);
    }

    [Fact]
    public async Task An_upload_with_two_types_has_no_type()
    {
        await types.Add(new TenantId("github", "1"), "A", "x", default);
        await types.Add(new TenantId("github", "1"), "B", "x", default);
        Assert.Null((await UploadOne("1")).TypeId);
    }

    [Fact]
    public async Task An_upload_for_a_tenant_without_types_seeds_Meeting_and_uses_it()
    {
        var recording = await UploadOne("1");
        Assert.Equal("Meeting", (await types.List(new TenantId("github", "1"), default)).Single().Name);
        Assert.NotNull(recording.TypeId);
    }

    [Fact]
    public async Task Interrupted_upload_resumes_from_the_head_offset()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(2500);
        var url = await Create(client, data.Length, "call.m4a");
        await Patch(client, url, data, 0, 1000);

        var offset = (int)await Offset(client, url);
        Assert.Equal(1000, offset);
        Assert.Empty(recordings.Items);
        var last = await Patch(client, url, data, offset, data.Length - offset);

        Assert.Equal(HttpStatusCode.NoContent, last.StatusCode);
        Assert.Single(recordings.Items);
    }

    [Fact]
    public async Task Anonymous_upload_is_401_and_unlisted_user_is_403()
    {
        Assert.Equal(HttpStatusCode.Unauthorized, (await Client().SendAsync(Tus(HttpMethod.Options, "/api/uploads"))).StatusCode);
        var stranger = await SignedIn(this, "3");
        Assert.Equal(HttpStatusCode.Forbidden, (await stranger.SendAsync(Tus(HttpMethod.Options, "/api/uploads"))).StatusCode);
    }

    [Fact]
    public async Task Another_tenant_cannot_read_the_recording()
    {
        var owner = await SignedIn(this, "1");
        var data = Bytes(10);
        var url = await Create(owner, data.Length, "a.m4a");
        var id = Guid.Parse((await Patch(owner, url, data, 0, 10)).Headers.GetValues("X-Tatl-Recording").Single());

        Assert.Equal(HttpStatusCode.OK, (await owner.GetAsync($"/api/recordings/{id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn(this, "2")).GetAsync($"/api/recordings/{id}")).StatusCode);
    }

    [Fact]
    public async Task Another_tenant_gets_404_on_the_upload_and_no_recording()
    {
        var owner = await SignedIn(this, "1");
        var other = await SignedIn(this, "2");
        var data = Bytes(100);
        var url = await Create(owner, data.Length, "a.m4a");
        await Patch(owner, url, data, 0, 50);

        Assert.Equal(HttpStatusCode.NotFound, (await other.SendAsync(Tus(HttpMethod.Head, url))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await Patch(other, url, data, 50, 50)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await other.SendAsync(Tus(HttpMethod.Delete, url))).StatusCode);
        Assert.Empty(recordings.Items);

        Assert.Equal(HttpStatusCode.NoContent, (await Patch(owner, url, data, 50, 50)).StatusCode);
        Assert.Equal(new TenantId("github", "1"), Assert.Single(recordings.Items.Values).Tenant);
    }

    [Fact]
    public async Task Upload_over_1_GB_is_413()
    {
        var request = Tus(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Upload-Length", ((1L << 30) + 1).ToString());
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await (await SignedIn(this, "1")).SendAsync(request)).StatusCode);
    }

    [Fact]
    public async Task Expired_incomplete_upload_is_removed()
    {
        using var short_ = host.WithWebHostBuilder(b => b.UseSetting("Uploads:Expiration", "00:00:01"));
        var client = short_.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("https://localhost"), AllowAutoRedirect = false });
        await client.GetAsync("/.auth/login/github?userId=1");
        var data = Bytes(100);
        var url = await Create(client, data.Length, "a.m4a");
        await Patch(client, url, data, 0, 50);

        var sweeper = short_.Services.GetRequiredService<UploadSweeper>();
        var deadline = DateTime.UtcNow.AddSeconds(30);
        HttpStatusCode status;
        string[] leftover;
        do
        {
            await Task.Delay(250);
            await sweeper.Sweep(default);
            status = (await client.SendAsync(Tus(HttpMethod.Head, url))).StatusCode;
            // The HEAD answer can turn 404 while the store still deletes the upload's files: wait for the directory to empty.
            leftover = Directory.GetFiles(Path.Combine(root, ".tus"));
        } while ((status != HttpStatusCode.NotFound || leftover.Length > 0) && DateTime.UtcNow < deadline);

        Assert.Equal(HttpStatusCode.NotFound, status);
        Assert.Empty(leftover);
    }

    private static async Task<string> CreateWith(HttpClient client, int length, string fileName, string? lastModified = null)
    {
        var request = Tus(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Upload-Length", length.ToString());
        var meta = $"filename {Convert.ToBase64String(Encoding.UTF8.GetBytes(fileName))}";
        if (lastModified is not null) meta += $",lastModified {Convert.ToBase64String(Encoding.UTF8.GetBytes(lastModified))}";
        request.Headers.Add("Upload-Metadata", meta);
        return (await client.SendAsync(request)).Headers.Location!.ToString();
    }

    [Theory]
    [InlineData(".m4a", null, "recording")]
    [InlineData("x.m4a", "99999999999999999", "x")]
    public async Task Odd_file_names_and_dates_still_make_a_valid_recording(string fileName, string? lastModified, string title)
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        var url = await CreateWith(client, data.Length, fileName, lastModified);
        Assert.Equal(HttpStatusCode.NoContent, (await Patch(client, url, data, 0, 10)).StatusCode);
        Assert.Equal(title, Assert.Single(recordings.Items.Values).Title);
    }

    [Fact]
    public async Task A_long_file_name_gives_a_title_the_form_can_save()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        await Patch(client, await CreateWith(client, data.Length, new string('a', 300) + ".m4a"), data, 0, 10);
        Assert.Equal(200, Assert.Single(recordings.Items.Values).Title.Length);
    }

    [Fact]
    public async Task An_empty_upload_is_rejected()
    {
        var request = Tus(HttpMethod.Post, "/api/uploads");
        request.Headers.Add("Upload-Length", "0");
        Assert.Equal(HttpStatusCode.BadRequest, (await (await SignedIn(this, "1")).SendAsync(request)).StatusCode);
    }

    [Fact]
    public async Task Concatenation_is_not_offered_and_a_final_upload_cannot_join_another_tenant_partial()
    {
        var other = await SignedIn(this, "2");
        var partial = Tus(HttpMethod.Post, "/api/uploads");
        partial.Headers.Add("Upload-Length", "10");
        partial.Headers.Add("Upload-Concat", "partial");
        var partialUrl = (await other.SendAsync(partial)).Headers.Location?.ToString() ?? "/api/uploads/none";
        await Patch(other, partialUrl, Bytes(10), 0, 10);

        var final = Tus(HttpMethod.Post, "/api/uploads");
        final.Headers.Add("Upload-Concat", $"final;{partialUrl}");
        Assert.NotEqual(HttpStatusCode.Created, (await (await SignedIn(this, "1")).SendAsync(final)).StatusCode);
        Assert.Empty(recordings.Items);
        var options = await other.SendAsync(Tus(HttpMethod.Options, "/api/uploads"));
        Assert.DoesNotContain("concatenation", options.Headers.GetValues("Tus-Extension").Single());
    }

    [Fact]
    public async Task A_failed_completion_is_finished_by_the_sweep()
    {
        var client = await SignedIn(this, "1");
        var data = Bytes(10);
        var url = await Create(client, data.Length, "a.m4a");
        recordings.FailNextAdd = true;
        Assert.Equal(HttpStatusCode.InternalServerError, (await Patch(client, url, data, 0, 10)).StatusCode);
        Assert.Empty(recordings.Items);

        await host.Services.GetRequiredService<UploadSweeper>().Sweep(default);

        Assert.Single(recordings.Items);
        Assert.Empty(Directory.GetFiles(Path.Combine(root, ".tus")));
    }
}
