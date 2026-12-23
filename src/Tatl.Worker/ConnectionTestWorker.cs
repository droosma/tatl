using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Worker;

/// <summary>Leases connection tests and runs them. It has its own loop, so a long pipeline job does not delay a test.</summary>
public class ConnectionTestWorker(IServiceScopeFactory scopes, ILogger<ConnectionTestWorker> logger) : BackgroundService
{
    public static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(2);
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
                logger.LogError(e, "Connection test loop failed");
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
    }

    /// <summary>Returns false when no test was waiting.</summary>
    public async Task<bool> ProcessOne(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var tests = scope.ServiceProvider.GetRequiredService<IConnectionTests>();
        if (await tests.Lease(LeaseDuration, ct) is not { } test) return false;
        string? reason = null;
        try
        {
            await scope.ServiceProvider.GetServices<IConnectionTester>().Single(t => t.Service == test.Service).Run(test.Tenant, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw; // The lease expires and the next worker takes the test.
        }
        catch (Exception e)
        {
            reason = PipelineFailure.ReasonOf(e);
            // Never the exception or its message: it can hold a service reply.
            logger.LogWarning("The {Service} connection test failed: {Reason} ({Error}) {Stack}", test.Service, reason, e.GetType().Name, e is PipelineFailure ? null : e.StackTrace);
        }

        await tests.Finish(test, reason, CancellationToken.None);
        return true;
    }
}
