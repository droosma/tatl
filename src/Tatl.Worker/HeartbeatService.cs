using Tatl.Core;

namespace Tatl.Worker;

/// <summary>Writes a heartbeat every minute so /health can see the worker. Own loop: a long job must not stop it.</summary>
public sealed class HeartbeatService(IServiceScopeFactory scopes, ILogger<HeartbeatService> logger) : BackgroundService
{
    public TimeSpan Interval { get; init; } = TimeSpan.FromMinutes(1);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(Interval);
        do
        {
            try
            {
                using var scope = scopes.CreateScope();
                await scope.ServiceProvider.GetRequiredService<IWorkerHeartbeat>().Beat("worker", stoppingToken);
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                logger.LogWarning(e, "Could not write the worker heartbeat");
            }
        } while (await WaitNext(timer, stoppingToken));
    }

    private static async Task<bool> WaitNext(PeriodicTimer timer, CancellationToken ct)
    {
        try { return await timer.WaitForNextTickAsync(ct); }
        catch (OperationCanceledException) { return false; }
    }
}
