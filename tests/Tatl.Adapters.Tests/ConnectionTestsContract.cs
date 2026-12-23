using Tatl.Core;
using Tatl.TestSupport;

namespace Tatl.Adapters.Tests;

/// <summary>The rules of <see cref="IConnectionTests"/>, run against the in-memory and the Postgres store.</summary>
public static class ConnectionTestsContract
{
    private static readonly TenantId One = TenantId.Parse("github:1");
    private static readonly TenantId Two = TenantId.Parse("github:2");
    private static readonly TimeSpan Live = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan Expired = TimeSpan.FromSeconds(-1);

    public static async Task Request_lease_finish(IConnectionTests tests)
    {
        Assert.Null(await tests.Get(One, ConnectionService.Speech, default));
        await tests.Request(One, ConnectionService.Speech, default);
        var pending = (await tests.Get(One, ConnectionService.Speech, default))!;
        Assert.Equal((ConnectionTestStatus.Pending, null, null), (pending.Status, pending.Reason, pending.FinishedAt));

        await tests.Request(One, ConnectionService.Speech, default); // no second test while Pending
        Assert.Equal(pending.RequestedAt, (await tests.Get(One, ConnectionService.Speech, default))!.RequestedAt);

        var lease = (await tests.Lease(Live, default))!;
        Assert.Equal((One, ConnectionService.Speech), (lease.Tenant, lease.Service));
        Assert.Null(await tests.Lease(Live, default));
        await tests.Request(One, ConnectionService.Speech, default); // no second test while Running
        Assert.Equal(ConnectionTestStatus.Running, (await tests.Get(One, ConnectionService.Speech, default))!.Status);
        Assert.Null(await tests.Lease(Live, default));

        await tests.Finish(lease, null, default);
        var passed = (await tests.Get(One, ConnectionService.Speech, default))!;
        Assert.Equal((ConnectionTestStatus.Passed, null), (passed.Status, passed.Reason));
        Assert.NotNull(passed.FinishedAt);

        // A finished test can run again; the old lease no longer counts.
        await tests.Request(One, ConnectionService.Speech, default);
        await tests.Finish(lease, "speech-auth", default);
        Assert.Equal(ConnectionTestStatus.Pending, (await tests.Get(One, ConnectionService.Speech, default))!.Status);
        var again = (await tests.Lease(Live, default))!;
        await tests.Finish(again, "speech-auth", default);
        var failed = (await tests.Get(One, ConnectionService.Speech, default))!;
        Assert.Equal((ConnectionTestStatus.Failed, "speech-auth"), (failed.Status, failed.Reason));

        Assert.Null(await tests.Get(Two, ConnectionService.Speech, default));
        Assert.Null(await tests.Get(One, ConnectionService.Claude, default));
    }

    public static async Task A_lost_worker_ends_after_three_attempts(IConnectionTests tests)
    {
        await tests.Request(One, ConnectionService.Claude, default);
        for (var attempt = 1; attempt <= IConnectionTests.MaxAttempts; attempt++)
        {
            Assert.NotNull(await tests.Lease(Expired, default));
        }

        Assert.Null(await tests.Lease(Live, default));
        var test = (await tests.Get(One, ConnectionService.Claude, default))!;
        Assert.Equal((ConnectionTestStatus.Failed, "internal"), (test.Status, test.Reason));
        Assert.NotNull(test.FinishedAt);
    }

    public static async Task A_request_on_an_expired_lease_starts_again(IConnectionTests tests)
    {
        await tests.Request(One, ConnectionService.Claude, default);
        var lost = (await tests.Lease(Expired, default))!;
        await tests.Request(One, ConnectionService.Claude, default);
        Assert.Equal(ConnectionTestStatus.Pending, (await tests.Get(One, ConnectionService.Claude, default))!.Status);
        await tests.Finish(lost, null, default);
        Assert.Equal(ConnectionTestStatus.Pending, (await tests.Get(One, ConnectionService.Claude, default))!.Status);
    }
}

public class InMemoryConnectionTestsTests
{
    [Fact]
    public Task Request_lease_finish() => ConnectionTestsContract.Request_lease_finish(new InMemoryConnectionTests());

    [Fact]
    public Task A_lost_worker_ends_after_three_attempts() => ConnectionTestsContract.A_lost_worker_ends_after_three_attempts(new InMemoryConnectionTests());

    [Fact]
    public Task A_request_on_an_expired_lease_starts_again() => ConnectionTestsContract.A_request_on_an_expired_lease_starts_again(new InMemoryConnectionTests());
}
