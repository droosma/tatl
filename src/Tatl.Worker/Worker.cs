using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Worker;

/// <summary>Leases a job, runs the pipeline for its recording, then completes or fails the job.</summary>
public class Worker(IServiceScopeFactory scopes, ILogger<Worker> logger) : BackgroundService
{
    public static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(30);
    public TimeSpan PollInterval { get; init; } = TimeSpan.FromSeconds(2);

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
        try
        {
            var recording = await scope.ServiceProvider.GetRequiredService<IRecordingRepository>().Get(lease.Tenant, lease.RecordingId, ct)
                ?? throw new InvalidOperationException($"Recording {lease.RecordingId} not found.");
            await scope.ServiceProvider.GetRequiredService<PipelineRunner>().Run(recording, ct);
            await queue.Complete(lease, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw; // The lease expires and another worker takes the job.
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Job {Job} failed", lease.JobId);
            await queue.Fail(lease, PipelineFailure.ReasonOf(e), CancellationToken.None);
        }

        return true;
    }
}
