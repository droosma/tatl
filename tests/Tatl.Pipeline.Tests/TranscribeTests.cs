using System.Net;
using System.Text;
using System.Text.Json;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.TestSupport;
using Tatl.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Pipeline.Tests;

[Collection("UsageMetrics")]
public class TranscribeTests
{
    private const string Key = "super-secret-key-1234";
    private static readonly TenantId Tenant = new("github", "1");
    private static readonly Uri Endpoint = new("https://x.cognitiveservices.azure.com/");

    private sealed class Handler(params (HttpStatusCode, string)[] responses) : HttpMessageHandler
    {
        public int Calls;
        public HttpRequestMessage? Last;
        public string? Definition, AudioType;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var (status, body) = responses[Math.Min(Calls++, responses.Length - 1)];
            Last = request;
            var form = (MultipartFormDataContent)request.Content!;
            foreach (var part in form)
            {
                var name = part.Headers.ContentDisposition!.Name!.Trim('"');
                if (name == "definition") Definition = await part.ReadAsStringAsync(ct);
                if (name == "audio") AudioType = part.Headers.ContentType!.MediaType;
                await part.ReadAsByteArrayAsync(ct);
            }

            return new HttpResponseMessage(status) { Content = new StringContent(body) };
        }
    }

    private sealed class Connections(bool configured = true) : ISpeechConnectionStore
    {
        public Task Save(TenantId t, Uri e, string k, CancellationToken ct) => Task.CompletedTask;
        public Task<SpeechConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<SpeechConnection?>(configured ? new SpeechConnection(t, Endpoint, "1234", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectKey(TenantId t, CancellationToken ct) => Task.FromResult<string?>(configured ? Key : null);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Store : IArtifactStore, IStepStore, IRecordingRepository
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct)
        {
            foreach (var k in Files.Keys.Where(k => k.StartsWith(prefix, StringComparison.Ordinal)).ToList()) Files.Remove(k);
            return Task.CompletedTask;
        }
        public Task<bool> Delete(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(false);
        public Task<PartOutcome> AddPart(TenantId t, Guid id, int number, string fileName, string contentType, long sizeBytes, CancellationToken ct) => throw new NotSupportedException();
        public Task CompletePart(TenantId t, Guid id, int number, CancellationToken ct) => throw new NotSupportedException();
        public Task<PartOutcome> SetPartOrder(TenantId t, Guid id, IReadOnlyList<int> numbers, CancellationToken ct) => throw new NotSupportedException();
        public Task<IReadOnlyList<RecordingPart>> Parts(TenantId t, Guid id, CancellationToken ct) => Task.FromResult<IReadOnlyList<RecordingPart>>([]);
        public readonly Dictionary<string, byte[]> Files = [];
        public readonly Dictionary<string, StepRecord> Records = [];
        public Recording? Rec;
    public Task<int> RenameLabel(TenantId t, LabelKind kind, string from, string to, CancellationToken ct) => throw new NotSupportedException();
        public Task<int> DeleteLabel(TenantId t, LabelKind kind, string value, CancellationToken ct) => throw new NotSupportedException();
        public Task<Suggestions> Suggestions(TenantId t, CancellationToken ct) => throw new NotSupportedException();
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
        public Task<StepRecord?> Get(TenantId t, Guid id, string step, CancellationToken ct) => Task.FromResult(Records.GetValueOrDefault(step));
        public Task Put(TenantId t, StepRecord r, CancellationToken ct) { Records[r.Step] = r; return Task.CompletedTask; }
        public Task Add(Recording r, CancellationToken ct) => Task.CompletedTask;
        public Task<Recording?> Get(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(Rec);
        public Task<IReadOnlyList<Recording>> List(TenantId t, CancellationToken ct) => Task.FromResult<IReadOnlyList<Recording>>([]);
        public Task<IReadOnlyList<(TenantId Tenant, Guid Id, RecordingState State)>> ListStates(IReadOnlyCollection<TenantId> tenants, CancellationToken ct) => Task.FromResult<IReadOnlyList<(TenantId, Guid, RecordingState)>>([]);
        public Task<bool> UpdateMetadata(TenantId t, Guid id, RecordingPatch p, CancellationToken ct) => Task.FromResult(true);
        public Task<bool> SetState(Guid id, RecordingState s, string? reason, double? detail, RecordingState? expected, CancellationToken ct)
        {
            Rec = Rec! with { State = s, FailureReason = reason, FailureDetail = detail }; return Task.FromResult(true);
        }
        public Task QueueUploaded(Recording r, CancellationToken ct) => Task.CompletedTask;
        public Task<bool> TryMarkQueuedForRetry(TenantId t, Guid id, CancellationToken ct) => Task.FromResult(false);
        public Task<int> RequeueForCorrection(TenantId t, CancellationToken ct) => Task.FromResult(0);
        public Task<bool?> ConfirmDetails(TenantId t, Guid id, CancellationToken ct) => Task.FromResult<bool?>(null);
        public Task<int> ConfirmStale(DateTimeOffset before, CancellationToken ct) => Task.FromResult(0);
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

    private static string Response(params (int? spk, int offset, int dur, string text)[] p) => JsonSerializer.Serialize(new
    {
        phrases = p.Select(x => new { speaker = x.spk, offsetMilliseconds = x.offset, durationMilliseconds = x.dur, text = x.text }),
    });

    private static (TranscribeStep step, Handler handler, Store store, Recording rec) Setup(Handler handler, int seconds = 100, bool configured = true)
    {
        var store = new Store();
        store.Files["audio.wav"] = Wav(seconds);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL,en-US", RecordingState.Converting, null);
        store.Rec = rec;
        var client = new AzureFastTranscriptionClient(new HttpClient(handler)) { Backoff = [TimeSpan.Zero] };
        return (new TranscribeStep(new Connections(configured), client), handler, store, rec);
    }

    private static PipelineRunner Runner(TranscribeStep step, Store store) => new([step], store, store, store);

    private static readonly string Good = Response((1, 0, 30000, "Hello."), (2, 30000, 30000, "Hi."), (null, 60000, 30000, "Bye."));

    [Fact]
    public async Task Speech_duration_and_audio_seconds_are_measured()
    {
        using var capture = new MeterCapture();
        var (step, _, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        await Runner(step, store).Run(rec, default);

        Assert.Equal("ok", Assert.Single(capture.Of("tatl.speech.duration")).Tags["result"]);
        Assert.Equal(100, Assert.Single(capture.Of("tatl.speech.audio_seconds")).Value);
        Assert.Empty(capture.Of("tatl.speech.errors"));
        capture.AssertNoForbiddenLabels();
    }

    [Fact]
    public async Task A_speech_error_is_counted_with_its_reason_code()
    {
        using var capture = new MeterCapture();
        var (step, _, store, rec) = Setup(new Handler((HttpStatusCode.Unauthorized, "")));
        await Assert.ThrowsAsync<PipelineFailure>(() => Runner(step, store).Run(rec, default));

        Assert.Equal(FailureCode.SpeechAuth.ToReason(), Assert.Single(capture.Of("tatl.speech.errors")).Tags["reason"]);
        Assert.Equal("error", Assert.Single(capture.Of("tatl.speech.duration")).Tags["result"]);
    }

    [Fact]
    public async Task Sends_url_key_and_definition_and_writes_the_transcript()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        await Runner(step, store).Run(rec, default);

        Assert.Equal("https://x.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2024-11-15", handler.Last!.RequestUri!.ToString());
        Assert.Equal(Key, handler.Last.Headers.GetValues("Ocp-Apim-Subscription-Key").Single());
        Assert.Equal("application/octet-stream", handler.AudioType);
        using var def = JsonDocument.Parse(handler.Definition!);
        Assert.Equal(["nl-NL", "en-US"], def.RootElement.GetProperty("locales").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal("[Guest-1]: Hello.\n[Guest-2]: Hi.\n[Unknown]: Bye.\n", Encoding.UTF8.GetString(store.Files["transcript.raw.txt"]));
        Assert.Equal(RecordingState.Done, store.Rec!.State);
    }

    [Fact]
    public async Task The_audio_length_is_counted_in_seconds()
    {
        using var metrics = new MetricCapture();
        var (step, _, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)), seconds: 100);
        await Runner(step, store).Run(rec, default);
        Assert.Equal(100, Assert.Single(metrics.Of("tatl.audio.seconds")).Value);
    }

    [Fact]
    public async Task Unconfirmed_details_wait_without_an_azure_call()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        store.Rec = rec with { DetailsConfirmed = false };
        await Runner(step, store).Run(store.Rec, default);
        Assert.Equal(0, handler.Calls);
        Assert.Equal(RecordingState.AwaitingDetails, store.Rec.State);
        Assert.Empty(store.Records);
        Assert.Equal(RecordingState.AwaitingDetails, (await step.Run(new StepContext(store.Rec, store, default))).WaitIn);
    }

    [Fact]
    public async Task Redirect_is_not_followed_and_fails_the_step()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.Found, "")));
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => Runner(step, store).Run(rec, default));
        Assert.Contains("302", e.Message);
        Assert.Equal("speech-unavailable", store.Rec!.FailureReason);
        Assert.Equal(1, handler.Calls);
    }

    [Fact]
    public async Task Truncated_transcript_fails_and_is_not_saved()
    {
        var (step, _, store, rec) = Setup(new Handler((HttpStatusCode.OK, Response((1, 0, 80000, "x")))));
        await Assert.ThrowsAsync<TruncatedTranscript>(() => Runner(step, store).Run(rec, default));
        Assert.Equal("speech-truncated", store.Rec!.FailureReason);
        Assert.Equal(0.8, store.Rec.FailureDetail);
        Assert.False(store.Files.ContainsKey("transcript.raw.txt"));
        Assert.True(store.Files.ContainsKey("speech.response.json"));
    }

    [Fact]
    public async Task Accept_builds_the_transcript_from_the_stored_response_and_a_rerun_makes_no_call()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.OK, Response((1, 0, 72000, "Hello."), (2, 72000, 100, "Hi.")))));
        var runner = Runner(step, store);
        await Assert.ThrowsAsync<TruncatedTranscript>(() => runner.Run(rec, default));
        Assert.Equal(0.721, store.Rec!.FailureDetail);

        Assert.True(await TranscriptAcceptance.Accept(store.Rec, store, store, store, default));
        Assert.Equal("[Guest-1]: Hello.\n[Guest-2]: Hi.\n", Encoding.UTF8.GetString(store.Files["transcript.raw.txt"]));
        Assert.Equal(RecordingState.Done, store.Rec.State);
        Assert.Null(store.Rec.FailureDetail);
        Assert.EndsWith("|accepted", store.Records["transcribe"].Fingerprint);

        await runner.Run(store.Rec with { State = RecordingState.Queued }, default);
        Assert.Equal(1, handler.Calls);
        Assert.Equal(RecordingState.Done, store.Rec.State);
    }

    [Fact]
    public async Task A_new_transcript_removes_the_transcript_clips()
    {
        var (step, _, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        store.Files["clip.transcript.1.wav"] = [1];
        store.Files["clip.speakers.1.wav"] = [1];
        await Runner(step, store).Run(rec, default);
        Assert.False(store.Files.ContainsKey("clip.transcript.1.wav"));
        Assert.True(store.Files.ContainsKey("clip.speakers.1.wav"));
    }

    [Fact]
    public async Task Accept_without_a_stored_response_is_false()
    {
        var (_, _, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        Assert.False(await TranscriptAcceptance.Accept(rec, store, store, store, default));
    }

    [Fact]
    public void Coverage_of_90_percent_passes_and_80_fails()
    {
        TranscriptFormatter.EnsureComplete([new Phrase(1, 0, 90000, "x")], TimeSpan.FromSeconds(100));
        var e = Assert.Throws<TruncatedTranscript>(() => TranscriptFormatter.EnsureComplete([new Phrase(1, 0, 80000, "x")], TimeSpan.FromSeconds(100)));
        Assert.Equal(0.8, e.Coverage);
        Assert.Equal(FailureCode.SpeechTruncated, e.Code);
    }

    [Fact]
    public async Task Unauthorized_fails_with_speech_auth_and_never_leaks_the_key()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.Unauthorized, "bad key " + Key)));
        await Assert.ThrowsAsync<PipelineFailure>(() => Runner(step, store).Run(rec, default));
        Assert.Equal("speech-auth", store.Rec!.FailureReason);
        Assert.Equal(1, handler.Calls);
        Assert.DoesNotContain(Key, store.Rec.FailureReason);
    }

    [Fact]
    public async Task Retries_429_twice_then_succeeds()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.TooManyRequests, ""), (HttpStatusCode.TooManyRequests, ""), (HttpStatusCode.OK, Good)));
        await Runner(step, store).Run(rec, default);
        Assert.Equal(3, handler.Calls);
        Assert.Equal(RecordingState.Done, store.Rec!.State);
    }

    [Fact]
    public async Task Server_error_three_times_fails()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.InternalServerError, "oops")));
        await Assert.ThrowsAsync<PipelineFailure>(() => Runner(step, store).Run(rec, default));
        Assert.Equal(3, handler.Calls);
        Assert.Equal(RecordingState.Failed, store.Rec!.State);
        Assert.Equal("speech-unavailable", store.Rec.FailureReason);
    }

    [Fact]
    public async Task Rerun_with_same_wav_and_locales_makes_no_call()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        var runner = Runner(step, store);
        await runner.Run(rec, default);
        await runner.Run(rec, default);
        Assert.Equal(1, handler.Calls);

        store.Rec = store.Rec! with { Locales = "nl-NL" }; // the PATCH; the runner reads it fresh
        await runner.Run(rec, default);
        Assert.Equal(2, handler.Calls);
    }

    [Fact]
    public async Task Without_a_connection_fails_with_speech_not_configured()
    {
        var (step, handler, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)), configured: false);
        await Assert.ThrowsAsync<PipelineFailure>(() => Runner(step, store).Run(rec, default));
        Assert.Equal("speech-not-configured", store.Rec!.FailureReason);
        Assert.Equal(0, handler.Calls);
    }

    [Fact]
    public async Task Combined_phrases_are_used_when_there_are_no_phrases_and_empty_output_fails()
    {
        var (step, _, store, rec) = Setup(new Handler((HttpStatusCode.OK, """{"phrases":[],"combinedPhrases":[{"text":"all text"}]}""")));
        await Runner(step, store).Run(rec, default);
        Assert.Equal("[Unknown]: all text\n", Encoding.UTF8.GetString(store.Files["transcript.raw.txt"]));

        var (step2, _, store2, rec2) = Setup(new Handler((HttpStatusCode.OK, """{"phrases":[],"combinedPhrases":[]}""")));
        await Assert.ThrowsAsync<PipelineFailure>(() => Runner(step2, store2).Run(rec2, default));
        Assert.Equal("speech-empty", store2.Rec!.FailureReason);
    }

    private sealed class WavWriter(byte[] wav) : IProcessRunner
    {
        public int Calls;
        public Task<ProcessResult> Run(string file, IReadOnlyList<string> args, TimeSpan timeout, CancellationToken ct)
        {
            Calls++;
            File.WriteAllBytes(args[^1], wav);
            return Task.FromResult(new ProcessResult(0, ""));
        }
    }

    [Fact]
    public async Task Convert_then_transcribe_then_retry_makes_one_speech_call_and_no_second_convert()
    {
        var (_, handler, store, rec) = Setup(new Handler((HttpStatusCode.OK, Good)));
        store.Files.Clear();
        store.Files["original.m4a"] = [1, 2, 3];
        var ffmpeg = new WavWriter(Wav(100));
        var convert = new ConvertStep(ffmpeg, Microsoft.Extensions.Options.Options.Create(new PipelineOptions()));
        var transcribe = new TranscribeStep(new Connections(), new AzureFastTranscriptionClient(new HttpClient(handler)));
        var runner = new PipelineRunner([convert, transcribe], store, store, store);

        await runner.Run(rec, default);
        Assert.Equal(RecordingState.Done, store.Rec!.State);
        Assert.Equal(["convert", "transcribe"], store.Records.Keys.Order());

        // Retry after Failed: same inputs, so both steps are skipped.
        await runner.Run(store.Rec with { State = RecordingState.Queued }, default);
        Assert.Equal(1, handler.Calls);
        Assert.Equal(1, ffmpeg.Calls);
        Assert.Equal(RecordingState.Done, store.Rec.State);
    }
}
