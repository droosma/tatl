using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Azure AI Speech fast transcription (api-version 2024-11-15), key auth. Retries 429 and 5xx.</summary>
public sealed class AzureFastTranscriptionClient(HttpClient http) : IFastTranscriptionClient
{
    public const string ApiVersion = "2024-11-15";

    public TimeSpan[] Backoff { get; init; } = [TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(20)];

    public async Task<string> Transcribe(FastTranscriptionRequest request, CancellationToken ct)
    {
        var started = Stopwatch.GetTimestamp();
        string? error = null;
        try { return await Send(request, ct); }
        catch (Exception e) when (!(e is OperationCanceledException && ct.IsCancellationRequested))
        {
            error = PipelineFailure.ReasonOf(e);
            throw;
        }
        finally { if (!ct.IsCancellationRequested) PipelineMetrics.Speech(Stopwatch.GetElapsedTime(started), error); }
    }

    private async Task<string> Send(FastTranscriptionRequest request, CancellationToken ct)
    {
        // The limit covers all attempts. Its cancellation is a timeout, not a stop of the caller.
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        if (request.Timeout is { } timeout) limit.CancelAfter(timeout);
        var url = $"{request.Endpoint.AbsoluteUri.TrimEnd('/')}/speechtotext/transcriptions:transcribe?api-version={ApiVersion}";
        var definition = JsonSerializer.Serialize(new
        {
            locales = request.Locales,
            diarization = new { enabled = true, maxSpeakers = request.MaxSpeakers },
            profanityFilterMode = "None",
        });

        for (var attempt = 1; ; attempt++)
        {
            request.Wav.Position = 0;
            using var message = new HttpRequestMessage(HttpMethod.Post, url);
            message.Headers.Add("Ocp-Apim-Subscription-Key", request.Key);
            var audio = new UndisposedStreamContent(request.Wav);
            audio.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            var def = new StringContent(definition, System.Text.Encoding.UTF8, "application/json");
            message.Content = new MultipartFormDataContent { { audio, "audio", "audio.wav" }, { def, "definition" } };

            using var response = await http.SendAsync(message, limit.Token);
            if (response.StatusCode == HttpStatusCode.OK) return await response.Content.ReadAsStringAsync(limit.Token);
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden) throw new PipelineFailure(FailureCode.SpeechAuth, $"Speech returned HTTP {(int)response.StatusCode}.");

            var retryable = response.StatusCode == HttpStatusCode.TooManyRequests || (int)response.StatusCode >= 500;
            if (!retryable || attempt >= request.MaxAttempts)
            {
                var detail = (await response.Content.ReadAsStringAsync(limit.Token)).Trim();
                throw new PipelineFailure(FailureCode.SpeechUnavailable, $"Transcription failed: HTTP {(int)response.StatusCode} {detail[..Math.Min(detail.Length, 500)]}");
            }

            await Task.Delay(Backoff[Math.Min(attempt - 1, Backoff.Length - 1)], limit.Token);
        }
    }
}

/// <summary>Streams the audio without closing it, so a retry can rewind and send it again.</summary>
file sealed class UndisposedStreamContent(Stream stream) : HttpContent
{
    protected override Task SerializeToStreamAsync(Stream target, System.Net.TransportContext? context) => stream.CopyToAsync(target);

    protected override bool TryComputeLength(out long length)
    {
        length = stream.Length - stream.Position;
        return true;
    }
}
