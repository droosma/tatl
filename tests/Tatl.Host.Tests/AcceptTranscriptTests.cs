using System.Net;
using System.Text;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Host.Tests;

public class AcceptTranscriptTests : IDisposable
{
    private sealed class MemorySteps : IStepStore
    {
        public readonly Dictionary<string, StepRecord> Records = [];
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Records.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Records[r.Step] = r; return Task.CompletedTask; }
    }

    private static readonly TenantId Owner = new("github", "1");
    private readonly string root = Path.Combine(Path.GetTempPath(), "tatl-test-" + Guid.NewGuid().ToString("N"));
    private readonly MemoryRecordings recordings = new();
    private readonly MemorySteps steps = new();
    private readonly WebApplicationFactory<Program> host;

    public AcceptTranscriptTests() =>
        host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder => builder
            .UseEnvironment("Development")
            .UseSetting("Auth:AllowedUsers", "github:1, github:2")
            .UseSetting("Auth:FakeLogin:Enabled", "true")
            .UseSetting("Storage:DataRoot", root)
            .ConfigureServices(services =>
            {
                services.Replace(ServiceDescriptor.Singleton<IRecordingRepository>(recordings));
                services.Replace(ServiceDescriptor.Singleton<IStepStore>(steps));
            }));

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

    private static byte[] Wav(int seconds)
    {
        var data = seconds * 32000;
        var m = new MemoryStream();
        var w = new BinaryWriter(m);
        w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(data);
        w.Write(new byte[data]);
        return m.ToArray();
    }

    private async Task<Recording> Add(string reason)
    {
        var r = new Recording(Guid.NewGuid(), Owner, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Failed, reason, 0.72);
        recordings.Items[r.Id] = r;
        var store = new Tatl.Adapters.DiskArtifactStore(root);
        await store.Write(Owner, r.Id, "audio.wav", new MemoryStream(Wav(2)), default);
        await store.Write(Owner, r.Id, "speech.response.json", new MemoryStream(Encoding.UTF8.GetBytes(
            """{"phrases":[{"speaker":1,"offsetMilliseconds":0,"durationMilliseconds":1000,"text":"Hello."}]}""")), default);
        return r;
    }

    [Fact]
    public async Task Accept_builds_the_transcript_and_sets_Done()
    {
        var r = await Add("speech-truncated");
        var response = await (await SignedIn("1")).PostAsync($"/api/recordings/{r.Id}/accept-transcript", null);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(RecordingState.Done, recordings.Items[r.Id].State);
        Assert.Null(recordings.Items[r.Id].FailureDetail);
        Assert.EndsWith("|accepted", steps.Records["transcribe"].Fingerprint);
        await using var transcript = (await new Tatl.Adapters.DiskArtifactStore(root).OpenRead(Owner, r.Id, "transcript.raw.txt", default))!;
        Assert.Equal("[Guest-1]: Hello.\n", await new StreamReader(transcript).ReadToEndAsync());
    }

    [Fact]
    public async Task Accept_on_another_failure_is_409_and_on_another_tenant_is_404()
    {
        var auth = await Add("speech-auth");
        Assert.Equal(HttpStatusCode.Conflict, (await (await SignedIn("1")).PostAsync($"/api/recordings/{auth.Id}/accept-transcript", null)).StatusCode);
        Assert.Equal(RecordingState.Failed, recordings.Items[auth.Id].State);

        var truncated = await Add("speech-truncated");
        Assert.Equal(HttpStatusCode.NotFound, (await (await SignedIn("2")).PostAsync($"/api/recordings/{truncated.Id}/accept-transcript", null)).StatusCode);
        Assert.Equal(RecordingState.Failed, recordings.Items[truncated.Id].State);
    }
}
