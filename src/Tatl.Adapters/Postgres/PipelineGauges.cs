using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Options;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

/// <summary>
/// Samples the queue, the stuck recordings and the artifact folder, and shows them as observable gauges.
/// Gauge callbacks read cached values, so a scrape never waits for the database or the disk.
/// </summary>
public sealed class PipelineGauges : BackgroundService
{
    public static readonly TimeSpan QueueInterval = TimeSpan.FromSeconds(30);
    public static readonly TimeSpan DiskInterval = TimeSpan.FromMinutes(5);

    private readonly IServiceScopeFactory scopes;
    private readonly string dataRoot;
    private long pending, stuck, bytes;
    private double oldest;
    private DateTimeOffset diskSampledAt = DateTimeOffset.MinValue;

    public PipelineGauges(IServiceScopeFactory scopes, IOptions<TatlStorageOptions> storage)
    {
        this.scopes = scopes;
        dataRoot = storage.Value.DataRoot;
        var meter = TatlTelemetry.Meter;
        meter.CreateObservableGauge("tatl.queue.pending", () => Interlocked.Read(ref pending), "{job}");
        meter.CreateObservableGauge("tatl.queue.oldest_pending_age", () => Volatile.Read(ref oldest), "s");
        meter.CreateObservableGauge("tatl.recordings.stuck", () => Interlocked.Read(ref stuck), "{recording}");
        meter.CreateObservableGauge("tatl.artifacts.bytes", () => Interlocked.Read(ref bytes), "By");
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(QueueInterval);
        do
        {
            try { await Sample(stoppingToken); }
            catch (Exception e) when (e is not OperationCanceledException) { /* shortcut: a failed sample keeps the last values, add a log line when this misleads */ }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public async Task Sample(CancellationToken ct)
    {
        using (var scope = scopes.CreateScope())
        {
            var row = (await scope.ServiceProvider.GetRequiredService<TatlDbContext>().Database.SqlQuery<GaugeRow>($"""
                SELECT count(*) FILTER (WHERE status = 'Pending' AND (not_before IS NULL OR not_before <= now())) AS pending,
                    COALESCE(EXTRACT(EPOCH FROM now() - min(enqueued_at) FILTER (WHERE status = 'Pending' AND (not_before IS NULL OR not_before <= now())))::float8, 0) AS oldest,
                    -- The Retry rule: a running state with no Pending job and no Leased job with a live lease.
                    (SELECT count(*) FROM recordings r WHERE r.state IN ('Converting', 'Transcribing', 'Correcting', 'Writing', 'Finalizing')
                        AND NOT EXISTS (SELECT 1 FROM pipeline_jobs j WHERE j.recording_id = r.id
                            AND (j.status = 'Pending' OR (j.status = 'Leased' AND j.lease_expires_at > now())))) AS stuck
                FROM pipeline_jobs
                """).ToListAsync(ct))[0];
            Interlocked.Exchange(ref pending, row.Pending);
            Interlocked.Exchange(ref stuck, row.Stuck);
            Volatile.Write(ref oldest, row.Oldest);
        }

        if (DateTimeOffset.UtcNow - diskSampledAt < DiskInterval) return;
        diskSampledAt = DateTimeOffset.UtcNow;
        Interlocked.Exchange(ref bytes, await Task.Run(() => FolderBytes(dataRoot), ct));
    }

    private static long FolderBytes(string root) => !Directory.Exists(root) ? 0 :
        new DirectoryInfo(root).EnumerateFiles("*", new EnumerationOptions { RecurseSubdirectories = true, IgnoreInaccessible = true }).Sum(f => f.Length);

    private sealed record GaugeRow(long Pending, double Oldest, long Stuck);
}
