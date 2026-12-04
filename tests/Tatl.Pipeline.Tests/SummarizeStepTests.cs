using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class SummarizeStepTests
{
    private const string Token = "oauth-token-0123456789abcdef";
    private static readonly TenantId Tenant = new("github", "1");
    // SHA-256 of src/transcribe_tool/prompt.md in the CLI repo, with CRLF changed to LF (this repo stores LF; the CLI file has CRLF).
    private const string CliPromptSha = "397AE348B2A9B3C488EE28235B3760949D618CE851035DECA8C068F33D1E768C";

    private sealed class Connections(bool configured = true) : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, string m, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<ClaudeConnection?>(configured ? new ClaudeConnection(t, "cdef", "haiku", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(configured ? Token : null);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Cli(Func<int, IReadOnlyList<string>, string, ClaudeCliResult> reply) : IClaudeCli
    {
        public readonly List<(IReadOnlyList<string> Args, string Stdin, IReadOnlyDictionary<string, string> Env)> Calls = [];
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Calls.Add((arguments, stdin, environment));
            return Task.FromResult(reply(Calls.Count, arguments, stdin));
        }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public readonly Dictionary<string, byte[]> Files = [];
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    private static ClaudeCliResult Ok(string text, bool truncated = false) =>
        new(0, JsonSerializer.Serialize(new { result = text, stop_reason = truncated ? "max_tokens" : "end_turn" }), "");

    // Each line is about 2000 chars: 14 lines make 2 chunks of 30000 chars.
    private static string TwoChunks() => string.Concat(Enumerable.Range(1, 20).Select(i => $"[Guest-1]: {new string('x', 2000)} {i}\n"));

    private static string Prompt(IReadOnlyList<string> args) => args[args.ToList().IndexOf("--system-prompt") + 1];

    private static ClaudeCliResult Normal(int n, IReadOnlyList<string> args, string stdin) => Ok(Prompt(args) == SummaryPrompts.Audit ? "AUDITED" : "reply");

    private static (SummarizeStep step, StepContext ctx, Artifacts store) Setup(IClaudeCli cli, string corrected, string title = "", bool configured = true, string model = "sonnet")
    {
        var store = new Artifacts();
        store.Files["transcript.corrected.txt"] = Encoding.UTF8.GetBytes(corrected);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, title, [], [], "nl-NL", RecordingState.Summarizing, null);
        var step = new SummarizeStep(new Connections(configured), new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions { SummaryModel = model }));
        return (step, new StepContext(rec, store, default), store);
    }

    [Fact]
    public async Task No_connection_blocks_with_no_process()
    {
        var cli = new Cli(Normal);
        var (step, ctx, _) = Setup(cli, "a\n", configured: false);
        var e = await Assert.ThrowsAsync<PipelineBlocked>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeNotConfigured, e.Code);
        Assert.Empty(cli.Calls);
    }

    [Fact]
    public async Task Happy_path_makes_two_ledger_calls_a_draft_and_an_audit()
    {
        var cli = new Cli(Normal);
        var (step, ctx, store) = Setup(cli, TwoChunks());
        var result = await step.Run(ctx);

        Assert.Equal("summary.draft.md", result.ArtifactName);
        Assert.Equal("AUDITED", Encoding.UTF8.GetString(store.Files["summary.draft.md"]));
        Assert.Equal(4, cli.Calls.Count);
        Assert.Equal([SummaryPrompts.FactExtraction, SummaryPrompts.FactExtraction, SummarizeStep.DraftPrompt, SummaryPrompts.Audit], cli.Calls.Select(c => Prompt(c.Args)));
        Assert.Contains("## Fact Ledger 2", cli.Calls[2].Stdin);
        Assert.Contains("## Draft summary\n\nreply", cli.Calls[3].Stdin);
        Assert.StartsWith("You are performing the coverage pass for a meeting summary.\n", SummaryPrompts.FactExtraction);
        Assert.EndsWith("Do not describe the audit.", SummaryPrompts.Audit);
    }

    [Fact]
    public async Task Arguments_name_the_model_and_the_token_is_only_in_the_environment()
    {
        var cli = new Cli(Normal);
        var (step, ctx, _) = Setup(cli, "a\n");
        await step.Run(ctx);
        foreach (var (args, _, env) in cli.Calls)
        {
            Assert.Equal("sonnet", args[args.ToList().IndexOf("--model") + 1]);
            Assert.DoesNotContain(args, a => a.Contains(Token));
            Assert.Equal(Token, env["CLAUDE_CODE_OAUTH_TOKEN"]);
        }
        Assert.Equal([SummarizeStep.LedgerRequest, SummarizeStep.DraftRequest, SummarizeStep.AuditRequest], cli.Calls.Select(c => c.Args[1]));
    }

    [Theory]
    [InlineData("Bilateraal X", true)]
    [InlineData("", false)]
    public async Task Title_is_the_subject_line_of_every_stdin(string title, bool subject)
    {
        var cli = new Cli(Normal);
        var (step, ctx, _) = Setup(cli, "a\n", title);
        await step.Run(ctx);
        Assert.All(cli.Calls, c => Assert.Equal(subject, c.Stdin.StartsWith("**Subject/Agenda**: Bilateraal X\n\n")));
        if (!subject) Assert.All(cli.Calls, c => Assert.DoesNotContain("Subject/Agenda", c.Stdin));
    }

    [Fact]
    public async Task Rerun_after_a_failure_at_the_audit_makes_only_the_audit_call()
    {
        var failing = true;
        var cli = new Cli((n, args, stdin) => n == 3 && failing ? new ClaudeCliResult(1, "", "boom") : Normal(n, args, stdin));
        var (step, ctx, store) = Setup(cli, "a\n");
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
        Assert.Equal("claude-failed", e.Code.ToReason());
        Assert.False(store.Files.ContainsKey("summary.draft.md"));

        failing = false;
        cli.Calls.Clear();
        await step.Run(ctx);
        Assert.Single(cli.Calls);
        Assert.Equal(SummaryPrompts.Audit, Prompt(cli.Calls[0].Args));
        Assert.Equal("AUDITED", Encoding.UTF8.GetString(store.Files["summary.draft.md"]));
    }

    [Fact]
    public async Task State_with_another_fingerprint_is_discarded()
    {
        var cli = new Cli(Normal);
        var (step, ctx, store) = Setup(cli, "a\n");
        store.Files["summarize.state.json"] = JsonSerializer.SerializeToUtf8Bytes(new SummarizeState("other", ["old"], "old draft", "old audit"));
        await step.Run(ctx);
        Assert.Equal(3, cli.Calls.Count);
    }

    [Fact]
    public async Task Truncated_ledger_reply_is_split_in_two_halves()
    {
        var cli = new Cli((n, args, stdin) => n == 1 ? Ok("cut", truncated: true) : Normal(n, args, stdin));
        var (step, ctx, store) = Setup(cli, "a\nb\n");
        await step.Run(ctx);
        Assert.Equal(5, cli.Calls.Count);
        Assert.EndsWith("L0001: a", cli.Calls[1].Stdin);
        Assert.EndsWith("L0002: b", cli.Calls[2].Stdin);
        var state = JsonSerializer.Deserialize<SummarizeState>(store.Files["summarize.state.json"])!;
        Assert.Equal("### Sub-ledger 1\n\nreply\n\n### Sub-ledger 2\n\nreply", state.Ledgers.Single());
    }

    [Fact]
    public async Task Truncated_single_line_ledger_fails()
    {
        var (step, ctx, _) = Setup(new Cli((_, _, _) => Ok("cut", truncated: true)), "a\n");
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeFailed, e.Code);
    }

    [Theory]
    [InlineData(3)] // draft
    [InlineData(4)] // audit
    public async Task Truncated_draft_or_audit_reply_fails(int call)
    {
        var cli = new Cli((n, args, stdin) => n == call ? Ok("cut", truncated: true) : Normal(n, args, stdin));
        var (step, ctx, store) = Setup(cli, TwoChunks());
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeFailed, e.Code);
        Assert.False(store.Files.ContainsKey("summary.draft.md"));
    }

    [Fact]
    public async Task Quota_at_ledger_2_blocks_and_the_rerun_skips_ledger_1()
    {
        var blocked = true;
        var cli = new Cli((n, args, stdin) => n == 2 && blocked ? new ClaudeCliResult(1, "", "rate limit reached") : Normal(n, args, stdin));
        var (step, ctx, _) = Setup(cli, TwoChunks());
        var e = await Assert.ThrowsAsync<PipelineBlocked>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeQuota, e.Code);

        blocked = false;
        cli.Calls.Clear();
        await step.Run(ctx);
        Assert.Equal(3, cli.Calls.Count);
        Assert.DoesNotContain("L0001:", cli.Calls[0].Stdin);
    }

    [Fact]
    public async Task Title_change_keeps_the_fingerprint_and_model_change_changes_it()
    {
        var (a, ctxA, _) = Setup(new Cli(Normal), "a\n", "one");
        var (b, ctxB, _) = Setup(new Cli(Normal), "a\n", "two");
        var (c, ctxC, _) = Setup(new Cli(Normal), "a\n", "one", model: "opus");
        Assert.Equal(await a.Fingerprint(ctxA), await b.Fingerprint(ctxB));
        Assert.NotEqual(await a.Fingerprint(ctxA), await c.Fingerprint(ctxC));
    }

    [Fact]
    public void Embedded_draft_prompt_is_the_cli_file()
    {
        using var s = typeof(SummarizeStep).Assembly.GetManifestResourceStream("Tatl.Pipeline.Prompts.summary.md")!;
        Assert.Equal(CliPromptSha, Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(ToBytes(s)).Replace("\r\n", "\n")))));
    }

    private static byte[] ToBytes(Stream s) { var m = new MemoryStream(); s.CopyTo(m); return m.ToArray(); }
}
