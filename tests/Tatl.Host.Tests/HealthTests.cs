using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Tatl.Core;

namespace Tatl.Host.Tests;

public class HealthTests
{
    private sealed class FakeHeartbeat(Func<DateTimeOffset?> latest) : IWorkerHeartbeat
    {
        public Task Beat(string worker, CancellationToken ct) => Task.CompletedTask;
        public Task<DateTimeOffset?> Latest(CancellationToken ct) => Task.FromResult(latest());
    }

    private static async Task<(HttpStatusCode, string)> Get(IWorkerHeartbeat? heartbeat, double graceMinutes = 0)
    {
        using var factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
        {
            b.UseSetting("Health:StartGraceMinutes", graceMinutes.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (heartbeat is not null) b.ConfigureServices(s => s.AddScoped(_ => heartbeat));
        });
        var response = await factory.CreateClient().GetAsync("/health");
        return (response.StatusCode, (await response.Content.ReadAsStringAsync()).Trim());
    }

    [Fact]
    public async Task Without_a_database_health_is_ok_and_parts_are_off()
    {
        var (status, body) = await Get(null);
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("""{"status":"ok","db":"off","worker":"off"}""", body);
    }

    [Fact]
    public async Task Fresh_heartbeat_is_ok()
    {
        var (status, body) = await Get(new FakeHeartbeat(() => DateTimeOffset.UtcNow.AddSeconds(-30)));
        Assert.Equal(HttpStatusCode.OK, status);
        Assert.Equal("""{"status":"ok","db":"ok","worker":"ok"}""", body);
    }

    [Fact]
    public async Task Heartbeat_older_than_five_minutes_is_503_with_worker_stale()
    {
        var (status, body) = await Get(new FakeHeartbeat(() => DateTimeOffset.UtcNow.AddMinutes(-6)));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, status);
        Assert.Equal("""{"status":"unavailable","db":"ok","worker":"stale"}""", body);
    }

    [Fact]
    public async Task Unreachable_database_is_503_with_db_down()
    {
        var (status, body) = await Get(new FakeHeartbeat(() => throw new InvalidOperationException("connection closed")));
        Assert.Equal(HttpStatusCode.ServiceUnavailable, status);
        Assert.Equal("""{"status":"unavailable","db":"down","worker":"unknown"}""", body);
    }

    [Fact]
    public async Task No_heartbeat_yet_passes_during_the_start_grace_and_fails_after()
    {
        var longerThanTheTestRun = TimeSpan.FromDays(365).TotalMinutes;
        Assert.Equal(HttpStatusCode.OK, (await Get(new FakeHeartbeat(() => null), longerThanTheTestRun)).Item1);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, (await Get(new FakeHeartbeat(() => null), graceMinutes: 0)).Item1);
    }
}
