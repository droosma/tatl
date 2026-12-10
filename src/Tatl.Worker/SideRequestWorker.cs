using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Worker;

/// <summary>Leases side requests and runs their handlers. It has its own loop, so a long pipeline job does not delay a clip.</summary>
public class SideRequestWorker(IServiceScopeFactory scopes, ILogger<SideRequestWorker> logger) : BackgroundService
{
    public static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(5);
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
                logger.LogError(e, "Side request loop failed");
                await Task.Delay(PollInterval, stoppingToken);
            }
        }
    }

    /// <summary>Returns false when no request was waiting.</summary>
    public async Task<bool> ProcessOne(CancellationToken ct)
    {
        using var scope = scopes.CreateScope();
        var queue = scope.ServiceProvider.GetRequiredService<ISideRequestQueue>();
        if (await queue.Lease(LeaseDuration, ct) is not { } request) return false;
        try
        {
            var recording = await scope.ServiceProvider.GetRequiredService<IRecordingRepository>().Get(request.Tenant, request.RecordingId, ct);
            if (recording is null) { await queue.Fail(request, "not-found", ct); return true; }
            var handler = scope.ServiceProvider.GetServices<ISideRequestHandler>().FirstOrDefault(h => h.Kind == request.Kind);
            if (handler is null) { await queue.Fail(request, "unknown-kind", ct); return true; }
            await handler.Handle(request, recording, ct);
            await queue.Complete(request, ct);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw; // The lease expires and the next worker takes the request.
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Side request {Request} ({Kind}) failed", request.Id, request.Kind);
            await queue.Fail(request, PipelineFailure.ReasonOf(e), CancellationToken.None);
        }

        return true;
    }
}
