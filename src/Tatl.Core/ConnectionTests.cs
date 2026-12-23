namespace Tatl.Core;

public enum ConnectionService { Speech, Claude }

public enum ConnectionTestStatus { Pending, Running, Passed, Failed }

/// <summary>The last test of one saved connection. The reason is a code, never a key, a token or a service reply.</summary>
public sealed record ConnectionTest(ConnectionService Service, ConnectionTestStatus Status, string? Reason, DateTimeOffset RequestedAt, DateTimeOffset? FinishedAt);

public sealed record LeasedConnectionTest(TenantId Tenant, ConnectionService Service, Guid RequestId);

/// <summary>One test per tenant and service. Saving or deleting a connection removes its test.</summary>
public interface IConnectionTests
{
    public const int MaxAttempts = 3;

    /// <summary>No effect while the test is Pending, or Running with a live lease.</summary>
    Task Request(TenantId tenant, ConnectionService service, CancellationToken ct);

    Task<ConnectionTest?> Get(TenantId tenant, ConnectionService service, CancellationToken ct);

    /// <summary>The oldest Pending test, or a Running one with an expired lease. A test whose lease expired <see cref="MaxAttempts"/> times fails with <c>internal</c>.</summary>
    Task<LeasedConnectionTest?> Lease(TimeSpan duration, CancellationToken ct);

    /// <summary>A null reason passes. No effect when the request id is not the stored one.</summary>
    Task Finish(LeasedConnectionTest test, string? reason, CancellationToken ct);
}
