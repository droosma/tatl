using System.Collections.Concurrent;
using System.Diagnostics.Metrics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Tatl.Core;

namespace Tatl.Host;

public sealed record ClientReport(string Kind, string Message, string? Source, int? Line, string Version);

/// <summary>POST /api/telemetry/client: error and version reports from the PWA. Counters and a log line, nothing stored.</summary>
public static partial class TatlClientTelemetry
{
    public const int MaxBody = 2048;
    public const int MaxPerMinute = 30;
    private static readonly string[] ErrorKinds = ["error", "rejection", "outbox_stuck"];
    private static readonly Counter<long> Errors = TatlTelemetry.Meter.CreateCounter<long>("tatl.client.errors", "{error}", description: "Client-side errors reported by the PWA");
    private static readonly Counter<long> Sessions = TatlTelemetry.Meter.CreateCounter<long>("tatl.client.sessions", "{session}", description: "PWA page loads by app version");
    // shortcut: in-memory window per signed-in user, lost on restart; fine for one host.
    private static readonly ConcurrentDictionary<string, (long Window, int Count)> Windows = new();

    [GeneratedRegex("^[A-Za-z0-9._-]{1,20}$")]
    private static partial Regex VersionPattern();

    public static void MapTatlClientTelemetry(this RouteGroupBuilder api) =>
        api.MapPost("/telemetry/client", async (HttpContext context, TimeProvider time, ILoggerFactory logs) =>
        {
            var caller = context.Caller();
            var minute = time.GetUtcNow().ToUnixTimeSeconds() / 60;
            var window = Windows.AddOrUpdate($"{caller.Provider}:{caller.UserId}", (minute, 1), (_, w) => w.Window == minute ? (minute, w.Count + 1) : (minute, 1));
            if (window.Count > MaxPerMinute) return Results.StatusCode(StatusCodes.Status429TooManyRequests);

            if (context.Request.ContentLength > MaxBody) return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);
            var buffer = new byte[MaxBody + 1];
            var read = 0;
            int n;
            while (read < buffer.Length && (n = await context.Request.Body.ReadAsync(buffer.AsMemory(read), context.RequestAborted)) > 0) read += n;
            if (read > MaxBody) return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);

            ClientReport? report;
            try { report = JsonSerializer.Deserialize<ClientReport>(Encoding.UTF8.GetString(buffer, 0, read), new JsonSerializerOptions(JsonSerializerDefaults.Web)); }
            catch (JsonException) { return Results.BadRequest(); }
            var isStart = report?.Kind == "start";
            if (report is null || report.Version is null || !VersionPattern().IsMatch(report.Version) || report.Message is null
                || !(isStart || ErrorKinds.Contains(report.Kind)))
            {
                return Results.BadRequest();
            }

            if (isStart)
            {
                Sessions.Add(1, new KeyValuePair<string, object?>("version", report.Version));
            }
            else
            {
                Errors.Add(1, new KeyValuePair<string, object?>("kind", report.Kind));
                logs.CreateLogger("Tatl.Client").LogWarning("Client {Kind} in version {Version} at {Source}:{Line}: {Message}",
                    report.Kind, report.Version, report.Source?[..Math.Min(report.Source.Length, 200)], report.Line, report.Message[..Math.Min(report.Message.Length, 300)]);
            }

            return Results.NoContent();
        });
}
