using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Worker.Tests;

public class SideRequestWorkerTests
{
    private static readonly TenantId Tenant = TenantId.Parse("github:1");

    private sealed class Queue : ISideRequestQueue
    {
        public readonly Queue<SideRequest> Waiting = new();
        public readonly List<(string Outcome, string? Reason)> Finished = [];
        public Task<bool> Enqueue(TenantId t, Guid r, string k, string key, CancellationToken ct) => Task.FromResult(true);
        public Task<SideRequest?> Lease(TimeSpan d, CancellationToken ct) => Task.FromResult(Lock(() => Waiting.TryDequeue(out var r) ? r : null));
        private T Lock<T>(Func<T> f) { lock (Waiting) return f(); }
        public Task Complete(SideRequest r, CancellationToken ct) { Lock(() => { Finished.Add(("done", null)); return 0; }); return Task.CompletedTask; }
        public Task Fail(SideRequest r, string reason, CancellationToken ct) { Finished.Add(("failed", reason)); return Task.CompletedTask; }
        public Task<SideRequestState?> Latest(TenantId t, Guid r, string k, string key, CancellationToken ct) => Task.FromResult<SideRequestState?>(null);
    }

    private sealed class Handler(string kind, Exception? throws = null, Task? gate = null) : ISideRequestHandler
    {
        public string Kind => kind;
        public int Calls;
        public async Task Handle(SideRequest request, Recording recording, CancellationToken ct)
        {
            Calls++;
            if (gate is not null) await gate;
            if (throws is not null) throw throws;
        }
    }

    // Only Get is used; every other member throws.
    public class Repo : System.Reflection.DispatchProxy
    {
        private Recording? item;
        public static IRecordingRepository Create(Recording? item)
        {
            var proxy = Create<IRecordingRepository, Repo>();
            ((Repo)(object)proxy).item = item;
            return proxy;
        }
        protected override object? Invoke(System.Reflection.MethodInfo? m, object?[]? args) =>
            m!.Name == "Get" ? Task.FromResult(item is { } r && r.Tenant == (TenantId)args![0]! ? r : null) : throw new NotSupportedException(m.Name);
    }

    private static (SideRequestWorker, Queue, Recording) Setup(Recording? recording, params ISideRequestHandler[] handlers)
    {
        var queue = new Queue();
        var repo = Repo.Create(recording);
        var services = new ServiceCollection().AddSingleton<ISideRequestQueue>(queue).AddSingleton(repo);
        foreach (var h in handlers) services.AddSingleton(h);
        var provider = services.BuildServiceProvider();
        return (new SideRequestWorker(provider.GetRequiredService<IServiceScopeFactory>(), NullLogger<SideRequestWorker>.Instance), queue, recording!);
    }

    private static Recording NewRecording() =>
        new(Guid.NewGuid(), Tenant, "a", "a", 1, DateTimeOffset.UtcNow, null, "t", [], [], "", RecordingState.Done, null);

    [Fact]
    public async Task Runs_the_handler_of_the_kind_and_completes_without_a_state_change()
    {
        var recording = NewRecording();
        var handler = new Handler("html");
        var (worker, queue, _) = Setup(recording, new Handler("clip"), handler);
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, recording.Id, "html", "k"));
        Assert.True(await worker.ProcessOne(default));
        Assert.Equal(1, handler.Calls);
        Assert.Equal([("done", (string?)null)], queue.Finished);
        Assert.False(await worker.ProcessOne(default));
    }

    [Fact]
    public async Task An_unknown_kind_fails_the_request()
    {
        var recording = NewRecording();
        var (worker, queue, _) = Setup(recording);
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, recording.Id, "nope", "k"));
        await worker.ProcessOne(default);
        Assert.Equal([("failed", (string?)"unknown-kind")], queue.Finished);
    }

    [Fact]
    public async Task A_missing_recording_fails_the_request()
    {
        var (worker, queue, _) = Setup(null, new Handler("html"));
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, Guid.NewGuid(), "html", "k"));
        await worker.ProcessOne(default);
        Assert.Equal([("failed", (string?)"not-found")], queue.Finished);
    }

    [Fact]
    public async Task A_throwing_handler_fails_the_request_and_the_loop_goes_on()
    {
        var recording = NewRecording();
        var (worker, queue, _) = Setup(recording, new Handler("html", new PipelineFailure(FailureCode.ClaudeFailed, "x")), new Handler("clip", new InvalidOperationException("boom")));
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, recording.Id, "html", "k"));
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, recording.Id, "clip", "k"));
        Assert.True(await worker.ProcessOne(default));
        Assert.True(await worker.ProcessOne(default));
        Assert.Equal([("failed", (string?)FailureCode.ClaudeFailed.ToReason()), ("failed", "internal")], queue.Finished);
    }

    [Fact]
    public async Task A_blocked_handler_does_not_delay_a_clip_request()
    {
        var recording = NewRecording();
        var release = new TaskCompletionSource();
        var (worker, queue, _) = Setup(recording, new Handler("type-try", gate: release.Task), new Handler("clip"));
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, recording.Id, "type-try", "k"));
        queue.Waiting.Enqueue(new SideRequest(Guid.NewGuid(), Tenant, recording.Id, "clip", "k"));
        await worker.StartAsync(default);
        try
        {
            var until = DateTime.UtcNow.AddSeconds(10);
            while (queue.Finished.Count == 0 && DateTime.UtcNow < until) await Task.Delay(20);
            Assert.Single(queue.Finished); // the clip is done while the trial still waits
        }
        finally
        {
            release.SetResult();
            await worker.StopAsync(default);
        }
    }
}
