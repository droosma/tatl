using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Worker;

/// <summary>Leases a job, runs the pipeline for its recording, then completes or fails the job.</summary>
public class Worker(IServiceScopeFactory scopes, ILogger<Worker> logger) : BackgroundService
{
    public static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan QuotaDelay = TimeSpan.FromHours(1);
    public TimeSpan PollInterval { get; init; } = TimeSpan.FromSeconds(2);
    public TimeSpan RenewInterval { get; init; } = TimeSpan.FromMinutes(5);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                if (await ProcessOne(stoppingToken)) continue;
                await Task.Delay(PollInterval, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception e)
            {
                logger.LogError(e, "Worker loop failed");
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
    }

    /// <summary>Returns false when no job was waiting.</summary>
    public async Task<bool> ProcessOne(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var queue = scope.ServiceProvider.GetRequiredService<IJobQueue>();
        if (await queue.Lease(LeaseDuration, ct) is not { } lease) return false;
        using var stopRenewing = new CancellationTokenSource();
        var renewal = KeepLeased(lease, stopRenewing.Token);
        try
        {
            var recording = await scope.ServiceProvider.GetRequiredService<IRecordingRepository>().Get(lease.Tenant, lease.RecordingId, ct)
                ?? throw new InvalidOperationException($"Recording {lease.RecordingId} not found.");
            await scope.ServiceProvider.GetRequiredService<PipelineRunner>().Run(recording, ct);
            await queue.Complete(lease, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            await queue.Release(lease, CancellationToken.None); // The next worker takes the job at once.
            throw;
        }
        catch (PipelineBlocked b) when (b.State == RecordingState.BlockedQuota)
        {
            logger.LogWarning(b, "Job {Job} blocked by the usage limit", lease.JobId);
            await queue.Defer(lease, DateTimeOffset.UtcNow + QuotaDelay, CancellationToken.None);
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Job {Job} failed", lease.JobId);
            await queue.Fail(lease, PipelineFailure.ReasonOf(e), CancellationToken.None);
        }
        finally
        {
            await stopRenewing.CancelAsync();
            await renewal;
        }

        return true;
    }

    // Own scope: the pipeline uses the scope of the job, and a DbContext is not thread-safe.
    private async Task KeepLeased(Lease lease, CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var queue = scope.ServiceProvider.GetRequiredService<IJobQueue>();
        using var timer = new PeriodicTimer(RenewInterval);
        try
        {
            while (await timer.WaitForNextTickAsync(ct))
            {
                try { await queue.Renew(lease, LeaseDuration, ct); }
                catch (Exception e) when (e is not OperationCanceledException) { logger.LogWarning(e, "Could not renew the lease of job {Job}", lease.JobId); }
            }
        }
        catch (OperationCanceledException) { }
    }
}
