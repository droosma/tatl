using System.Diagnostics;
using System.Diagnostics.Metrics;
using Tatl.Core;

namespace Tatl.Host;

public static class TatlHealth
{
    public static readonly TimeSpan StaleAfter = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan DbTimeout = TimeSpan.FromSeconds(3);
    private static readonly long Started = Stopwatch.GetTimestamp();

    // Last result, read by the gauges. 1 ok, 0 not; age is -1 when no heartbeat exists.
    private static int db = 1, worker = 1;
    private static double age = -1;

    public static void AddTatlHealth(this WebApplicationBuilder builder)
    {
        TatlTelemetry.Meter.CreateObservableGauge("tatl.health.db", () => db, "1", description: "1 when the database answers, else 0");
        TatlTelemetry.Meter.CreateObservableGauge("tatl.health.worker", () => worker, "1", description: "1 when the worker heartbeat is fresh, else 0");
        TatlTelemetry.Meter.CreateObservableGauge("tatl.health.worker.heartbeat_age", () => age, "s", "Seconds since the newest worker heartbeat, -1 when none");
    }

    /// <summary>Without a database (Development) both parts are "off" and healthy.</summary>
    public static async Task<HealthReport> Check(IWorkerHeartbeat? heartbeat, TimeProvider time, TimeSpan grace, CancellationToken ct)
    {
        string dbState = "off", workerState = "off";
        if (heartbeat is not null)
        {
            DateTimeOffset? latest = null;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(DbTimeout);
            try
            {
                latest = await heartbeat.Latest(timeout.Token);
                dbState = "ok";
            }
            catch (Exception) when (!ct.IsCancellationRequested) { dbState = "down"; }

            age = latest is { } seen ? (time.GetUtcNow() - seen).TotalSeconds : -1;
            // Start grace: the worker starts after the host, so wait_healthy must pass on a fresh install.
            var fresh = latest is { } t && time.GetUtcNow() - t <= StaleAfter || Stopwatch.GetElapsedTime(Started) < grace;
            workerState = dbState != "ok" ? "unknown" : fresh ? "ok" : "stale";
        }

        db = dbState == "down" ? 0 : 1;
        worker = workerState is "ok" or "off" ? 1 : 0;
        return new(dbState is "ok" or "off" && workerState is "ok" or "off" ? "ok" : "unavailable", dbState, workerState);
    }
}
