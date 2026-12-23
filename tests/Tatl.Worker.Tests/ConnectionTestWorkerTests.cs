using System.Collections.Concurrent;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using Tatl.TestSupport;

namespace Tatl.Worker.Tests;

public class ConnectionTestWorkerTests
{
    private const string Secret = "secret-service-reply";
    private static readonly TenantId Tenant = TenantId.Parse("github:1");

    private sealed class Tester(ConnectionService service, Exception? throws) : IConnectionTester
    {
        public ConnectionService Service => service;
        public Task Run(TenantId tenant, CancellationToken ct) => throws is null ? Task.CompletedTask : Task.FromException(throws);
    }

    private sealed class BlockingTester : IConnectionTester
    {
        public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public ConnectionService Service => ConnectionService.Speech;
        public Task Run(TenantId tenant, CancellationToken ct)
        {
            Started.SetResult();
            return Task.Delay(Timeout.Infinite, ct);
        }
    }

    private sealed class Logs : ILogger<ConnectionTestWorker>
    {
        public ConcurrentBag<string> Lines { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel logLevel) => true;
        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception) + exception);
    }

    private static (ConnectionTestWorker, InMemoryConnectionTests, Logs) Setup(params IConnectionTester[] testers)
    {
        var tests = new InMemoryConnectionTests();
        var services = new ServiceCollection().AddSingleton<IConnectionTests>(tests);
        foreach (var t in testers) services.AddSingleton(t);
        var logs = new Logs();
        return (new ConnectionTestWorker(services.BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(), logs), tests, logs);
    }

    [Fact]
    public async Task Stores_passed_for_the_service_that_was_asked()
    {
        var (worker, tests, _) = Setup(new Tester(ConnectionService.Speech, new InvalidOperationException()), new Tester(ConnectionService.Claude, null));
        Assert.False(await worker.ProcessOne(default));
        await tests.Request(Tenant, ConnectionService.Claude, default);

        Assert.True(await worker.ProcessOne(default));

        Assert.Equal(ConnectionTestStatus.Passed, (await tests.Get(Tenant, ConnectionService.Claude, default))!.Status);
    }

    [Theory]
    [InlineData(true, "speech-auth")]
    [InlineData(false, "internal")]
    public async Task Stores_the_reason_code_and_never_logs_the_message(bool known, string reason)
    {
        Exception failure = known ? new PipelineFailure(FailureCode.SpeechAuth, Secret) : new InvalidOperationException(Secret);
        var (worker, tests, logs) = Setup(new Tester(ConnectionService.Speech, failure));
        await tests.Request(Tenant, ConnectionService.Speech, default);

        await worker.ProcessOne(default);

        var test = (await tests.Get(Tenant, ConnectionService.Speech, default))!;
        Assert.Equal((ConnectionTestStatus.Failed, reason), (test.Status, test.Reason));
        Assert.NotEmpty(logs.Lines);
        Assert.DoesNotContain(logs.Lines, l => l.Contains(Secret));
    }

    [Fact]
    public async Task A_worker_stop_leaves_the_test_running_for_the_next_worker()
    {
        var tester = new BlockingTester();
        var (worker, tests, _) = Setup(tester);
        await tests.Request(Tenant, ConnectionService.Speech, default);
        using var stop = new CancellationTokenSource();
        var run = worker.ProcessOne(stop.Token);
        await tester.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));

        await stop.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
        Assert.Equal(ConnectionTestStatus.Running, (await tests.Get(Tenant, ConnectionService.Speech, default))!.Status);
    }
}
