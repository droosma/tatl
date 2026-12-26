using System.ComponentModel;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class CorrectStepTests
{
    private const string Token = "oauth-token-0123456789abcdef";
    private static readonly TenantId Tenant = new("github", "1");

    private sealed class Connections(bool configured = true) : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<ClaudeConnection?>(configured ? new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(configured ? Token : null);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Cli(Func<int, string, ClaudeCliResult> reply) : IClaudeCli
    {
        public readonly List<(IReadOnlyList<string> Args, string Stdin, IReadOnlyDictionary<string, string> Env)> Calls = [];
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Calls.Add((arguments, stdin, environment));
            return Task.FromResult(reply(Calls.Count, stdin));
        }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public readonly Dictionary<string, byte[]> Files = [];
        public readonly List<string> Order = [];
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); Order.Add(name); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    private static ClaudeCliResult Ok(string text) => new(0, JsonSerializer.Serialize(new { result = text }), "");
    private static ClaudeCliResult NoChange(int _, string __) => Ok("NO_CORRECTIONS");

    // 2 chunks: each line is about 2000 chars, so 24000 chars hold 11 lines.
    private static string TwoChunkRaw() => string.Concat(Enumerable.Range(1, 14).Select(i => $"[Guest-1]: {new string('x', 2000)} {i}\n"));

    private static (CorrectStep step, StepContext ctx, Artifacts store) Setup(IClaudeCli cli, string raw, Connections? connections = null, InMemoryStepSettingsStore? settings = null)
    {
        var store = new Artifacts();
        store.Files["transcript.raw.txt"] = Encoding.UTF8.GetBytes(raw);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Correcting, null);
        var step = new CorrectStep(connections ?? new Connections(), new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()), settings ?? new InMemoryStepSettingsStore());
        return (step, new StepContext(rec, store, default), store);
    }

    [Fact]
    public async Task No_connection_blocks_with_no_process()
    {
        var cli = new Cli(NoChange);
        var (step, ctx, _) = Setup(cli, "a\n", new Connections(configured: false));
        var e = await Assert.ThrowsAsync<PipelineBlocked>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeNotConfigured, e.Code);
        Assert.Empty(cli.Calls);
    }

    [Fact]
    public async Task Happy_path_calls_per_chunk_and_writes_corrections_before_corrected()
    {
        var cli = new Cli(NoChange);
        var (step, ctx, store) = Setup(cli, TwoChunkRaw());
        var result = await step.Run(ctx);

        Assert.Equal("transcript.corrected.txt", result.ArtifactName);
        Assert.Equal(2, cli.Calls.Count);
        Assert.Equal(TwoChunkRaw(), Encoding.UTF8.GetString(store.Files["transcript.corrected.txt"]));
        Assert.True(store.Order.IndexOf("transcript.corrections.json") < store.Order.IndexOf("transcript.corrected.txt"));
        Assert.Equal("transcript.corrected.txt", store.Order[^1]);
    }

    [Fact]
    public async Task Corrections_file_uses_camelCase_keys_for_the_web_page()
    {
        var cli = new Cli((_, _) => Ok("L0001: [Guest-1]: fixed"));
        var (step, ctx, store) = Setup(cli, "[Guest-1]: hello\n");
        await step.Run(ctx);

        using var doc = System.Text.Json.JsonDocument.Parse(store.Files["transcript.corrections.json"]);
        var change = doc.RootElement.GetProperty("changes")[0];
        Assert.Equal(1, change.GetProperty("line").GetInt32());
        Assert.Contains("hello", change.GetProperty("before").GetString());
        Assert.Contains("fixed", change.GetProperty("after").GetString());
        Assert.True(doc.RootElement.TryGetProperty("skipped", out _));
    }

    [Fact]
    public async Task Call_passes_token_in_the_environment_and_model_in_the_arguments()
    {
        var cli = new Cli((_, stdin) => Ok("L0001: [Guest-1]: fixed"));
        var (step, ctx, store) = Setup(cli, "[Guest-1]: hello\n");
        await step.Run(ctx);

        var call = cli.Calls.Single();
        Assert.Equal(Token, call.Env["CLAUDE_CODE_OAUTH_TOKEN"]);
        Assert.DoesNotContain(Token, call.Args);
        Assert.DoesNotContain("--json-schema", call.Args);
        Assert.Equal("haiku", call.Args[call.Args.ToList().IndexOf("--model") + 1]);
        Assert.Equal("L0001: [Guest-1]: hello", call.Stdin);
        Assert.Equal("[Guest-1]: fixed\n", Encoding.UTF8.GetString(store.Files["transcript.corrected.txt"]));
    }

    [Fact]
    public async Task Rerun_after_a_failure_at_chunk_2_makes_no_call_for_chunk_1()
    {
        var failing = true;
        var cli = new Cli((n, _) => n == 2 && failing ? new ClaudeCliResult(1, "", "boom") : Ok("NO_CORRECTIONS"));
        var (step, ctx, store) = Setup(cli, TwoChunkRaw());
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
        Assert.Equal("claude-failed", e.Code.ToReason());
        Assert.False(store.Files.ContainsKey("transcript.corrected.txt"));

        failing = false;
        cli.Calls.Clear();
        await step.Run(ctx);
        Assert.Single(cli.Calls);
        Assert.DoesNotContain("L0001:", cli.Calls[0].Stdin);
        Assert.Equal(TwoChunkRaw(), Encoding.UTF8.GetString(store.Files["transcript.corrected.txt"]));
    }

    [Fact]
    public async Task State_with_another_fingerprint_is_discarded()
    {
        var cli = new Cli(NoChange);
        var (step, ctx, store) = Setup(cli, TwoChunkRaw());
        store.Files["correct.state.json"] = JsonSerializer.SerializeToUtf8Bytes(new CorrectionState("other", [new ChunkResult(["L0001: x"], [], [])]));
        await step.Run(ctx);
        Assert.Equal(2, cli.Calls.Count);
    }

    [Theory]
    [InlineData("Not logged in", FailureCode.ClaudeAuth, true)]
    [InlineData("rate limit reached", FailureCode.ClaudeQuota, true)]
    public async Task Auth_and_quota_results_block(string stderr, FailureCode code, bool blocked)
    {
        var cli = new Cli((_, _) => new ClaudeCliResult(1, "", stderr));
        var (step, ctx, _) = Setup(cli, "a\n");
        var e = await Assert.ThrowsAsync<PipelineBlocked>(() => step.Run(ctx));
        Assert.Equal(code, e.Code);
        Assert.True(blocked);
        Assert.DoesNotContain(stderr, e.Message);
    }

    [Fact]
    public async Task Failed_call_message_holds_no_cli_output()
    {
        var (step, ctx, _) = Setup(new Cli((_, _) => new ClaudeCliResult(1, """{"is_error":true,"result":"stdout-secret"}""", "stderr-secret")), "a\n");
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
        Assert.DoesNotContain("secret", e.Message);
    }

    [Fact]
    public async Task Empty_token_starts_no_process()
    {
        var cli = new Cli(NoChange);
        var call = new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance);
        var e = await Assert.ThrowsAsync<PipelineBlocked>(() => call.Ask("correct", "s", "r", "haiku", "in", "", TimeSpan.FromSeconds(1), default));
        Assert.Equal(FailureCode.ClaudeNotConfigured, e.Code);
        Assert.Empty(cli.Calls);
    }

    [Fact]
    public async Task Timeout_and_missing_cli_map_to_their_codes()
    {
        foreach (var (ex, code) in new (Exception, FailureCode)[] { (new TimeoutException("t"), FailureCode.ClaudeUnavailable), (new Win32Exception("x"), FailureCode.ClaudeMissing) })
        {
            var (step, ctx, _) = Setup(new Throwing(ex), "a\n");
            var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
            Assert.Equal(code, e.Code);
        }
    }

    private sealed class Throwing(Exception e) : IClaudeCli
    {
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> a, string s, IReadOnlyDictionary<string, string> env, TimeSpan t, CancellationToken ct) => throw e;
    }

    [Fact]
    public async Task Empty_transcript_writes_empty_artifacts_with_no_call()
    {
        var cli = new Cli(NoChange);
        var (step, ctx, store) = Setup(cli, "");
        await step.Run(ctx);
        Assert.Empty(cli.Calls);
        Assert.Empty(store.Files["transcript.corrected.txt"]);
        Assert.True(store.Files.ContainsKey("transcript.corrections.json"));
    }

    [Fact]
    public async Task Model_change_changes_the_fingerprint()
    {
        var settings = new InMemoryStepSettingsStore();
        var (step, ctx, _) = Setup(new Cli(NoChange), "a\n", settings: settings);
        var before = await step.Fingerprint(ctx);
        settings.Set(PipelineSteps.Correct, true, "sonnet");
        Assert.NotEqual(before, await step.Fingerprint(ctx));
    }

    [Fact]
    public async Task Disabled_setting_means_the_step_does_not_apply()
    {
        var settings = new InMemoryStepSettingsStore();
        var (step, ctx, _) = Setup(new Cli(NoChange), "a\n", settings: settings);
        Assert.True(await step.Applies(ctx));
        settings.Set(PipelineSteps.Correct, false, "haiku");
        Assert.False(await step.Applies(ctx));
    }

    [Fact]
    public async Task The_model_comes_from_the_step_settings_not_the_connection()
    {
        var cli = new Cli((_, _) => Ok("NO_CORRECTIONS"));
        var (step, ctx, _) = Setup(cli, "a\n", settings: new InMemoryStepSettingsStore().Set(PipelineSteps.Correct, true, "sonnet"));
        await step.Run(ctx);
        var args = cli.Calls.Single().Args;
        Assert.Equal("sonnet", args[args.ToList().IndexOf("--model") + 1]);
    }

    [Fact]
    public void System_prompt_is_the_cli_prompt()
    {
        Assert.StartsWith("You are correcting a machine-generated meeting transcript\nbefore it is summarized.", CorrectStep.SystemPrompt);
        Assert.EndsWith("Return no heading, explanation, bullet marker, or code fence.", CorrectStep.SystemPrompt);
    }

    private static readonly CorrectionChange[] Changes = [new(2, "L0002: b", "L0002: B")];

    [Fact]
    public void CorrectedText_without_edits_applies_only_the_changes()
    {
        Assert.Equal("a\nB\nc\n", CorrectedText.Build("a\nb\nc\n", Changes, null));
    }

    [Fact]
    public void CorrectedText_applies_an_owner_edit_to_a_line_without_a_claude_change()
    {
        const string raw = "a\nb\nc\n";
        var hash = CorrectedText.RawHash(raw);
        Assert.Equal("a\nB\nmine\n", CorrectedText.Build(raw, Changes, new EditsFile(hash, new Dictionary<int, CorrectionEdit> { [3] = new("mine", false) })));
        Assert.Equal("a\nB\nc\n", CorrectedText.Build(raw, Changes, new EditsFile(hash, new Dictionary<int, CorrectionEdit> { [3] = new(null, true) })));
    }

    [Fact]
    public void CorrectedText_applies_after_and_revert_and_ignores_a_different_raw_hash()
    {
        const string raw = "a\nb\nc\n";
        Assert.Equal("a\nmine\nc\n", CorrectedText.Build(raw, Changes, new EditsFile(CorrectedText.RawHash(raw), new Dictionary<int, CorrectionEdit> { [2] = new("mine", false) })));
        Assert.Equal("a\nb\nc\n", CorrectedText.Build(raw, Changes, new EditsFile(CorrectedText.RawHash(raw), new Dictionary<int, CorrectionEdit> { [2] = new(null, true) })));
        Assert.Equal("a\nB\nc\n", CorrectedText.Build(raw, Changes, new EditsFile("other", new Dictionary<int, CorrectionEdit> { [2] = new("mine", false) })));
    }

    [Fact]
    public void CorrectedText_keeps_claudes_change_and_the_line_for_a_keep_only_edit()
    {
        const string raw = "a\nb\nc\n";
        var edits = new EditsFile(CorrectedText.RawHash(raw), new Dictionary<int, CorrectionEdit> { [2] = new(null, false, ["b"]), [3] = new(null, false, ["c"]) });
        Assert.Equal("a\nB\nc\n", CorrectedText.Build(raw, Changes, edits));
        Assert.Equal(new CorrectionRow(2, "b", "B", "B", null, null), Assert.Single(CorrectedText.Rows(raw, Changes, edits)));
    }

    private const string DoubtRaw = "[Guest-1]: helo tatl\n";

    private static string[] DoubtStates(EditsFile? edits, string raw = DoubtRaw, params string[] heard) =>
        CorrectedText.DoubtRows(raw, (heard.Length > 0 ? heard : ["helo", "tatl"]).Select(h => new TranscriptDoubt(h, "", [1])).ToList(), edits)
            .Select(d => d.Lines[0].State).ToArray();

    private static EditsFile DoubtEdit(string? after, params string[]? checks) =>
        new(CorrectedText.RawHash(DoubtRaw), new Dictionary<int, CorrectionEdit> { [1] = new(after, false, checks) });

    [Theory]
    [InlineData(null, "helo", "kept", "open")]
    [InlineData("[Guest-1]: hello tatl", "helo", "changed", "open")]
    [InlineData("[Guest-1]: helo Tatl", "tatl", "open", "changed")]
    [InlineData("[Guest-1]: helo Tatl", "helo,tatl", "kept", "changed")]
    [InlineData("[Guest-1]: hello tatl", "HELO,TATL", "changed", "kept")]
    public void DoubtRows_gives_each_possible_error_of_a_line_its_own_state(string? after, string checks, string first, string second)
    {
        Assert.Equal([first, second], DoubtStates(DoubtEdit(after, checks.Split(','))));
    }

    [Fact]
    public void DoubtRows_reads_a_file_without_checks_as_before_and_drops_checks_of_another_raw_text()
    {
        var old = JsonSerializer.SerializeToUtf8Bytes(new
        {
            rawSha256 = CorrectedText.RawHash(DoubtRaw),
            edits = new Dictionary<string, object> { ["1"] = new { after = "[Guest-1]: hello tatl", revert = false } },
        });
        Assert.Equal(["changed", "changed"], DoubtStates(CorrectStep.ReadEdits(old)));
        Assert.Equal(["open", "open"], DoubtStates(DoubtEdit(null, "helo"), "[Guest-1]: helo tatl again\n"));
    }

    [Fact]
    public void DoubtRows_keeps_a_check_when_a_new_draft_names_the_same_doubt_again()
    {
        var edits = DoubtEdit(null, "helo");
        Assert.Equal(["kept"], DoubtStates(edits, DoubtRaw, "helo"));
        Assert.Equal(["open", "kept"], DoubtStates(edits, DoubtRaw, "tatl", "Helo"));
    }

    [Fact]
    public async Task A_rerun_of_Correct_keeps_the_owner_edits_and_the_fingerprint()
    {
        var raw = "a\nb\nc\n";
        var cli = new Cli((_, _) => Ok("L0002: B"));
        var (step, ctx, store) = Setup(cli, raw);
        var before = await step.Fingerprint(ctx);
        store.Files[CorrectedText.EditsArtifact] = JsonSerializer.SerializeToUtf8Bytes(
            new EditsFile(CorrectedText.RawHash(raw), new Dictionary<int, CorrectionEdit> { [2] = new("mine", false) }), new JsonSerializerOptions(JsonSerializerDefaults.Web));
        await step.Run(ctx);
        Assert.Equal("a\nmine\nc\n", Encoding.UTF8.GetString(store.Files["transcript.corrected.txt"]));
        Assert.Equal(before, await step.Fingerprint(ctx));
    }
}
