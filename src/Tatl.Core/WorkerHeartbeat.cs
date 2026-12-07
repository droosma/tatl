namespace Tatl.Core;

/// <summary>What /health returns. Each part is "ok", "down" or "stale"; "off" means not configured.</summary>
public sealed record HealthReport(string Status, string Db, string Worker);

public interface IWorkerHeartbeat
{
    Task Beat(string worker, CancellationToken ct);

    /// <summary>The newest heartbeat of any worker, or null when none was written.</summary>
    Task<DateTimeOffset?> Latest(CancellationToken ct);
}
