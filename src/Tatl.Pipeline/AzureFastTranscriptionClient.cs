using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.Json.Nodes;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Azure AI Speech fast transcription (api-version 2024-11-15), key auth. Retries 429 and 5xx.</summary>
public sealed class AzureFastTranscriptionClient(HttpClient http) : IFastTranscriptionClient
{
    public const string ApiVersion = "2024-11-15";
    public const int Attempts = 3;

    public TimeSpan[] Backoff { get; init; } = [TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(20)];

    public async Task<IReadOnlyList<Phrase>> Transcribe(FastTranscriptionRequest request, CancellationToken ct)
    {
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

            using var response = await http.SendAsync(message, ct);
            if (response.StatusCode == HttpStatusCode.OK) return Parse(await response.Content.ReadAsStringAsync(ct));
            if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden) throw new PipelineFailure(FailureCode.SpeechAuth, $"Speech returned HTTP {(int)response.StatusCode}.");

            var retryable = response.StatusCode == HttpStatusCode.TooManyRequests || (int)response.StatusCode >= 500;
            if (!retryable || attempt == Attempts)
            {
                var detail = (await response.Content.ReadAsStringAsync(ct)).Trim();
                throw new PipelineFailure(retryable ? FailureCode.SpeechUnavailable : FailureCode.Internal, $"Transcription failed: HTTP {(int)response.StatusCode} {detail[..Math.Min(detail.Length, 500)]}");
            }

            await Task.Delay(Backoff[Math.Min(attempt - 1, Backoff.Length - 1)], ct);
        }
    }

    private static IReadOnlyList<Phrase> Parse(string json)
    {
        var root = JsonNode.Parse(json)?.AsObject() ?? [];
        var phrases = (root["phrases"] as JsonArray ?? [])
            .Select(p => new Phrase((int?)p?["speaker"], (long?)p?["offsetMilliseconds"] ?? 0, (long?)p?["durationMilliseconds"] ?? 0, (string?)p?["text"] ?? ""))
            .ToList();
        if (phrases.Count > 0) return phrases;

        var combined = string.Join("\n", (root["combinedPhrases"] as JsonArray ?? []).Select(c => (string?)c?["text"] ?? "")).Trim();
        if (combined.Length == 0) throw new PipelineFailure(FailureCode.SpeechEmpty, "Transcription produced no output.");
        return [new Phrase(null, 0, 0, combined)];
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
