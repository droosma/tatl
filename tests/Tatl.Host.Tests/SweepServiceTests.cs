using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace Tatl.Host.Tests;

public class SweepServiceTests
{
    private sealed class Throwing : UploadSweeper
    {
        public int Calls;
        public Throwing() : base(null!, "", null!) { }
        public override Task Sweep(CancellationToken ct) => ++Calls == 1 ? throw new IOException("disk") : Task.CompletedTask;
    }

    [Fact]
    public async Task A_sweep_that_throws_is_logged_and_the_next_sweep_runs()
    {
        var sweeper = new Throwing();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["Uploads:SweepInterval"] = "00:00:00.050" }).Build();
        using var service = new UploadSweepService(sweeper, config, NullLogger<UploadSweepService>.Instance);
        await service.StartAsync(default);
        while (sweeper.Calls < 3) await Task.Delay(20);
        await service.StopAsync(default);
        Assert.True(sweeper.Calls >= 3);
    }
}
