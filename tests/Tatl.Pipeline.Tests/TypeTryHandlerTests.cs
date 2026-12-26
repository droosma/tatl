using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class TypeTryHandlerTests
{
    private static readonly TenantId Tenant = new("github", "1");
    private const string Key = "k1";

    private sealed class Connections(bool configured = true) : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<ClaudeConnection?>(configured ? new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(configured ? "oauth-token-0123456789abcdef" : null);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Cli(string text = "# Trial\n\nBody.\n\n## Clarification Questions\n\n- Who?\n", int exit = 0, string stderr = "", bool hang = false) : IClaudeCli
    {
        public int Calls;
        public async Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Calls++;
            if (hang) await Task.Delay(Timeout.Infinite, ct);
            return new ClaudeCliResult(exit, exit == 0 ? JsonSerializer.Serialize(new { result = text, stop_reason = "end_turn" }) : "", stderr);
        }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public readonly Dictionary<string, byte[]> Files = [];
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    /// <summary>Only Get works: the handler reads nothing else.</summary>
    public class Repo : DispatchProxy
    {
        public Recording? Found;
        protected override object? Invoke(MethodInfo? method, object?[]? args) =>
            method!.Name == "Get" ? Task.FromResult(Found) : throw new NotSupportedException(method.Name);
    }

    private static readonly byte[] Transcript = Encoding.UTF8.GetBytes("[00:00] Ann: hello\n[00:05] Bob: bye\n");

    private static (TypeTryHandler Handler, Artifacts Store, Cli Cli, Recording Rec, Repo Repo) Setup(Cli cli, bool ledgers, bool token = true, TimeSpan? limit = null)
    {
        var store = new Artifacts();
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "Sync", [], [], "", RecordingState.Done, null);
        var settings = new InMemoryStepSettingsStore();
        store.Files[TranscribeStep.TranscriptArtifact] = Transcript;
        store.Files[OutputStep.TypeArtifact] = Encoding.UTF8.GetBytes("old type");
        store.Files["output.md"] = Encoding.UTF8.GetBytes("# Real output");
        // The fingerprint does not match: the stored ledgers count anyway.
        if (ledgers) store.Files[OutputStep.StateArtifact] = JsonSerializer.SerializeToUtf8Bytes(new OutputState("other-fingerprint", ["ledger"], "d", "a"));
        store.Files[TypeTry.KeyArtifact] = Encoding.ASCII.GetBytes(Key);
        store.Files[TypeTry.InstructionsArtifact] = Encoding.UTF8.GetBytes("Write a haiku.");
        var repo = DispatchProxy.Create<IRecordingRepository, Repo>();
        ((Repo)(object)repo).Found = rec;
        var handler = new TypeTryHandler(new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), new Connections(token), settings, store, repo) { Limit = limit ?? TimeSpan.FromMinutes(4) };
        return (handler, store, cli, rec, (Repo)(object)repo);
    }

    private static SideRequest Request(Recording rec, string key = Key) => new(Guid.NewGuid(), Tenant, rec.Id, TypeTry.Kind, key);

    [Fact]
    public async Task Valid_ledgers_need_one_call_and_nothing_else_changes()
    {
        var (handler, store, cli, rec, _) = Setup(new Cli(), true);
        var before = store.Files.Where(f => !f.Key.StartsWith(TypeTry.Prefix)).ToDictionary(f => f.Key, f => f.Value);
        await handler.Handle(Request(rec), rec, default);
        Assert.Equal(1, cli.Calls);
        Assert.Equal("# Trial\n\nBody.", Encoding.UTF8.GetString(store.Files[TypeTry.OutputArtifact])); // the question section is gone
        Assert.Equal(before.Count, store.Files.Count(f => !f.Key.StartsWith(TypeTry.Prefix)));
        foreach (var (name, bytes) in before) Assert.Equal(bytes, store.Files[name]);
    }

    [Fact]
    public async Task Missing_ledgers_are_made_again_and_not_stored()
    {
        var (handler, store, cli, rec, _) = Setup(new Cli(), false);
        await handler.Handle(Request(rec), rec, default);
        Assert.Equal(2, cli.Calls); // one chunk: ledger, then draft
        Assert.DoesNotContain(OutputStep.StateArtifact, store.Files.Keys);
    }

    [Fact]
    public async Task The_time_limit_ends_the_trial_as_a_failure_and_a_worker_stop_still_cancels()
    {
        var (handler, store, _, rec, _) = Setup(new Cli(hang: true), true, limit: TimeSpan.FromMilliseconds(50));
        Assert.Equal(FailureCode.ClaudeUnavailable, (await Assert.ThrowsAsync<PipelineFailure>(() => handler.Handle(Request(rec), rec, default))).Code);
        Assert.DoesNotContain(TypeTry.OutputArtifact, store.Files.Keys);

        // The normal limit, so the stop cannot race the limit.
        var (patient, _, _, rec2, _) = Setup(new Cli(hang: true), true);
        using var stop = new CancellationTokenSource(50);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => patient.Handle(Request(rec2), rec2, stop.Token));
    }

    [Fact]
    public async Task A_replaced_trial_or_a_deleted_recording_makes_no_call_and_writes_nothing()
    {
        var (handler, store, cli, rec, repo) = Setup(new Cli(), true);
        await handler.Handle(Request(rec, "old"), rec, default);
        repo.Found = null;
        await handler.Handle(Request(rec), rec, default);
        Assert.Equal(0, cli.Calls);
        Assert.DoesNotContain(TypeTry.OutputArtifact, store.Files.Keys);
    }

    [Fact]
    public async Task A_usage_limit_and_a_missing_token_use_the_pipeline_codes()
    {
        var (handler, store, _, rec, _) = Setup(new Cli(exit: 1, stderr: "usage limit reached"), true);
        Assert.Equal(FailureCode.ClaudeQuota, (await Assert.ThrowsAsync<PipelineBlocked>(() => handler.Handle(Request(rec), rec, default))).Code);
        Assert.DoesNotContain(TypeTry.OutputArtifact, store.Files.Keys);

        (handler, _, _, rec, _) = Setup(new Cli(), true, token: false);
        Assert.Equal(FailureCode.ClaudeNotConfigured, (await Assert.ThrowsAsync<PipelineBlocked>(() => handler.Handle(Request(rec), rec, default))).Code);
    }
}
