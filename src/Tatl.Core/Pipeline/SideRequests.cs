namespace Tatl.Core.Pipeline;

public enum SideRequestStatus { Pending, Leased, Done, Failed }

/// <summary>An owner request that runs in the worker but is not a pipeline step (an HTML page, an audio clip).</summary>
public sealed record SideRequest(Guid Id, TenantId Tenant, Guid RecordingId, string Kind, string Key);

public sealed record SideRequestState(SideRequestStatus Status, string? Reason);

public interface ISideRequestQueue
{
    /// <summary>False when a live (Pending or Leased) request with the same recording, kind and key exists.</summary>
    Task<bool> Enqueue(TenantId tenant, Guid recordingId, string kind, string key, CancellationToken ct);
    Task<SideRequest?> Lease(TimeSpan duration, CancellationToken ct);   // oldest Pending, or a Leased one whose lease expired
    Task Complete(SideRequest request, CancellationToken ct);
    Task Fail(SideRequest request, string reason, CancellationToken ct);
    /// <summary>The newest request for this recording, kind and key, or null.</summary>
    Task<SideRequestState?> Latest(TenantId tenant, Guid recordingId, string kind, string key, CancellationToken ct);
}

public interface ISideRequestHandler
{
    string Kind { get; }
    Task Handle(SideRequest request, Recording recording, CancellationToken ct);
}
