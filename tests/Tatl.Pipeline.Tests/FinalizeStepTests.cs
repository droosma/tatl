using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public class FinalizeStepTests
{
    private const string Token = "oauth-token-0123456789abcdef";
    private static readonly TenantId Tenant = new("github", "1");
    private const string Material = "# Summary\n\nText (L0001).\n\n## Clarification Questions\n\n1. [MATERIAL] Who owns X (L0010)?\n";

    private sealed class Connections(bool configured = true) : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) =>
            Task.FromResult<ClaudeConnection?>(configured ? new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow) : null);
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(configured ? Token : null);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Cli(Func<ClaudeCliResult> reply) : IClaudeCli
    {
        public readonly List<string> Stdins = [];
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Stdins.Add(stdin);
            return Task.FromResult(reply());
        }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public readonly Dictionary<string, byte[]> Files = [];
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    private static ClaudeCliResult Ok(string text) => new(0, JsonSerializer.Serialize(new { result = text, stop_reason = "end_turn" }), "");

    private static (FinalizeStep step, StepContext ctx, Artifacts store, Cli cli) Setup(string draft, int? items = null, string? sha = null, Func<ClaudeCliResult>? reply = null, bool configured = true)
    {
        var cli = new Cli(reply ?? (() => Ok("reply")));
        var store = new Artifacts();
        var bytes = Encoding.UTF8.GetBytes(draft);
        store.Files[OutputStep.DraftArtifact] = bytes;
        if (items is { } n)
            store.Files[FinalizeStep.AnswersArtifact] = JsonSerializer.SerializeToUtf8Bytes(new AnswersFile(sha ?? FinalizeStep.DraftHash(bytes),
                Enumerable.Range(1, n).Select(i => new AnswerItem($"Who owns X (L0010)?", $"Anna {i}")).ToList()));
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "", [], [], "nl-NL", RecordingState.Finalizing, null);
        var step = new FinalizeStep(new Connections(configured), new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()), new InMemoryStepSettingsStore());
        return (step, new StepContext(rec, store, default), store, cli);
    }

    private static string Output(Artifacts s) => Encoding.UTF8.GetString(s.Files[FinalizeStep.OutputArtifact]);

    [Fact]
    public async Task A_legacy_draft_still_finalizes()
    {
        var (step, ctx, store, _) = Setup("# Summary\n\nText.\n");
        store.Files["summary.draft.md"] = store.Files[OutputStep.DraftArtifact];
        store.Files.Remove(OutputStep.DraftArtifact);
        Assert.Equal("output.md", (await step.Run(ctx)).ArtifactName);
        Assert.Equal("# Summary\n\nText.", Output(store));
    }

    [Fact]
    public async Task No_question_section_writes_the_output_without_a_call()
    {
        var (step, ctx, store, cli) = Setup("# Summary\n\nText (L0001).\n");
        var result = await step.Run(ctx);
        Assert.Null(result.WaitIn);
        Assert.Equal("output.md", result.ArtifactName);
        Assert.Equal("# Summary\n\nText.", Output(store));
        Assert.Empty(cli.Stdins);
    }

    [Fact]
    public async Task Quality_review_section_is_removed_from_the_output()
    {
        var (step, ctx, store, _) = Setup("# Summary\n\nText.\n\n## Transcript Quality Review\n\nHeard: x\nLikely: y\nLines: L0001\n\n## Clarification Questions\n\n1. Is it fine?\n");
        await step.Run(ctx);
        Assert.Equal("# Summary\n\nText.", Output(store));
    }

    [Fact]
    public async Task Quality_review_section_is_removed_after_answers()
    {
        var (step, ctx, store, _) = Setup("# Summary\n\n## Transcript Quality Review\n\nHeard: x\nLikely: y\nLines: L0001\n\n## Clarification Questions\n\n[MATERIAL]\nQuestion: Who?\nLines: L0002\n", items: 1,
            reply: () => Ok("# Summary\n\n## Transcript Quality Review\n\n1. x\n"));
        await step.Run(ctx);
        Assert.DoesNotContain("Transcript Quality Review", Output(store));
    }

    [Theory]
    [InlineData("### Verduidelijkingsvragen\n\n")]
    [InlineData("**Verduidelijkingsvragen**\n\n")]
    [InlineData("")]
    public async Task Quality_removal_keeps_an_open_question_without_a_known_heading(string heading)
    {
        var (step, ctx, store, _) = Setup($"# Summary\n\n## Transcript Quality Review\n\nHeard: x\nLines: L0001\n\n{heading}[TERM]\nQuestion: Who?\nLines: L0002\n", items: 0);
        await step.Run(ctx);
        Assert.Contains("1. Who?", Output(store));
        Assert.DoesNotContain("Heard", Output(store));
    }

    [Fact]
    public async Task Unmarked_question_section_is_removed()
    {
        var (step, ctx, store, cli) = Setup("# Summary\n\nText.\n\n## Clarification Questions\n\n1. Is it fine?\n");
        await step.Run(ctx);
        Assert.DoesNotContain("Clarification", Output(store));
        Assert.Empty(cli.Stdins);
    }

    [Fact]
    public async Task Material_question_without_answers_waits()
    {
        var (step, ctx, store, cli) = Setup(Material);
        var result = await step.Run(ctx);
        Assert.Equal(RecordingState.AwaitingAnswers, result.WaitIn);
        Assert.DoesNotContain(FinalizeStep.OutputArtifact, store.Files.Keys);
        Assert.Empty(cli.Stdins);
    }

    [Fact]
    public async Task Answers_for_another_draft_wait()
    {
        var (step, ctx, _, _) = Setup(Material, items: 1, sha: "00");
        Assert.Equal(RecordingState.AwaitingAnswers, (await step.Run(ctx)).WaitIn);
    }

    [Fact]
    public async Task Skipped_answers_keep_the_question_without_marker_or_label()
    {
        var (step, ctx, store, cli) = Setup(Material, items: 0);
        await step.Run(ctx);
        Assert.Empty(cli.Stdins);
        Assert.Contains("## Clarification Questions\n\n1. Who owns X?", Output(store));
        Assert.DoesNotContain("[MATERIAL]", Output(store));
        Assert.DoesNotContain("L0010", Output(store));
    }

    [Fact]
    public void Integrate_prompt_replaces_the_warning_of_an_answered_question_only()
    {
        Assert.Contains("An answer also replaces the matching warning in the text", FinalizeStep.IntegratePrompt);
        Assert.Contains("An open question keeps its warning.", FinalizeStep.IntegratePrompt);
        Assert.Contains("When an answer settles a point, also remove an action that only had to find out or confirm that point, and the question about that action.", FinalizeStep.IntegratePrompt);
        Assert.Contains("Apart from the question about such a removed action, remove only the questions that received an answer and preserve unanswered questions", FinalizeStep.IntegratePrompt);
        Assert.Equal(3, FinalizeStep.PromptVersion);
    }

    [Fact]
    public async Task Options_never_reach_the_model_or_the_output()
    {
        var draft = "# Summary\n\n## Clarification Questions\n\n[MATERIAL]\nChanges: owner\nQuestion: Who owns X?\nWhy: Two.\nLines: L0010\nOptions: Anna | Bram\n";
        var (step, ctx, store, cli) = Setup(draft, items: 1, reply: () => Ok("# Summary\n\nAnna owns X.\n"));
        await step.Run(ctx);
        Assert.DoesNotContain("Options:", Assert.Single(cli.Stdins));
        Assert.DoesNotContain("Options:", Output(store));
        Assert.Contains("Anna owns X", Output(store));
    }

    [Fact]
    public async Task A_yes_answer_reaches_the_model_with_its_question()
    {
        var draft = "# Summary\n\n## Clarification Questions\n\n[IDENTITY]\nQuestion: Zijn Kees en Koos dezelfde persoon?\nWhy: Twee namen.\nLines: L0020\nOptions: Ja | Nee\n";
        var (step, ctx, store, cli) = Setup(draft);
        var question = Assert.Single(OutputText.ExtractQuestionItems(draft)).Raw;
        store.Files[FinalizeStep.AnswersArtifact] = JsonSerializer.SerializeToUtf8Bytes(
            new AnswersFile(FinalizeStep.DraftHash(store.Files[OutputStep.DraftArtifact]), [new AnswerItem(question, "Ja")]));
        await step.Run(ctx);
        var stdin = Assert.Single(cli.Stdins);
        Assert.Contains("Zijn Kees en Koos dezelfde persoon?", stdin);
        Assert.Contains("A: Ja", stdin);
    }

    private const string Normal = "# Summary\n\n## Notes\n\nOptions: rent or buy\n\n";
    private const string Asked = "## Clarification Questions\n\n[MATERIAL]\nChanges: owner\nQuestion: Who owns X?\nWhy: Two.\nLines: L0010\nOptions: Anna | Bram\n";

    [Fact]
    public async Task A_normal_options_line_stays_in_the_prompt_and_the_output()
    {
        var (step, ctx, store, cli) = Setup(Normal + Asked, items: 1, reply: () => Ok("# Summary\n\n## Notes\n\nOptions: rent or buy\n"));
        await step.Run(ctx);
        var stdin = Assert.Single(cli.Stdins);
        Assert.Contains("Options: rent or buy", stdin);
        Assert.DoesNotContain("Anna | Bram", stdin);
        Assert.Contains("Options: rent or buy", Output(store));

        (step, ctx, store, cli) = Setup(Normal + Asked, items: 0);
        await step.Run(ctx);
        Assert.Contains("Options: rent or buy", Output(store));
        Assert.DoesNotContain("Anna | Bram", Output(store));

        (step, ctx, store, cli) = Setup(Normal);
        await step.Run(ctx);
        Assert.Contains("Options: rent or buy", Output(store));
    }

    [Fact]
    public async Task One_answer_makes_one_call_and_cleans_the_reply()
    {
        var (step, ctx, store, cli) = Setup(Material, items: 1,
            reply: () => Ok("# Summary\n\n| Item | Evidence |\n|---|---|\n| Anna owns X (L0010) | L0010 |\n"));
        var result = await step.Run(ctx);
        Assert.Equal("output.md", result.ArtifactName);
        var stdin = Assert.Single(cli.Stdins);
        Assert.Contains("## Current Summary\n\n# Summary", stdin);
        Assert.Contains("1. Q: Who owns X (L0010)?\n   A: Anna 1", stdin);
        Assert.DoesNotContain("L0010", Output(store).Replace("\n", " ").Replace("Anna owns X", ""));
        Assert.DoesNotContain("Evidence", Output(store));
    }

    [Fact]
    public async Task Failed_call_keeps_the_answers_and_writes_no_output()
    {
        var (step, ctx, store, _) = Setup(Material, items: 1, reply: () => new ClaudeCliResult(1, "", "boom"));
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeFailed, e.Code);
        Assert.Contains(FinalizeStep.AnswersArtifact, store.Files.Keys);
        Assert.DoesNotContain(FinalizeStep.OutputArtifact, store.Files.Keys);
    }

    [Fact]
    public async Task No_token_blocks()
    {
        var (step, ctx, _, cli) = Setup(Material, items: 1, configured: false);
        var e = await Assert.ThrowsAsync<PipelineBlocked>(() => step.Run(ctx));
        Assert.Equal(FailureCode.ClaudeNotConfigured, e.Code);
        Assert.Empty(cli.Stdins);
    }

    [Fact]
    public async Task Fingerprint_changes_with_the_answers()
    {
        var (a, ca, _, _) = Setup(Material);
        var (b, cb, _, _) = Setup(Material, items: 1);
        Assert.NotEqual(await a.Fingerprint(ca), await b.Fingerprint(cb));
    }

    [Theory]
    [MemberData(nameof(OutputTextTests.Headings), MemberType = typeof(OutputTextTests))]
    public async Task Every_heading_form_waits_then_keeps_the_open_question_readable(string heading)
    {
        var draft = $"# Summary\n\n{heading}\n\n- **[TERM]**\nQuestion: Is it A or B?\nWhy: Both.\nLines: L0001\nOptions: A | B\n";
        var (step, ctx, _, _) = Setup(draft);
        Assert.Equal(RecordingState.AwaitingAnswers, (await step.Run(ctx)).WaitIn);

        (step, ctx, var store, _) = Setup(draft, items: 0);
        await step.Run(ctx);
        Assert.Equal($"# Summary\n\n{heading}\n\n1. Is it A or B?\n   Both.", Output(store));

        (step, ctx, store, _) = Setup(draft, items: 1, reply: () => Ok("# Summary\n\nIt is A.\n"));
        await step.Run(ctx);
        Assert.Equal("# Summary\n\nIt is A.", Output(store));
    }
}
