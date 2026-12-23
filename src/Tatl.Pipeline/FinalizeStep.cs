using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record AnswerItem(string Question, string Answer);

/// <summary>The contract with the host: the owner's answers to one draft. <paramref name="DraftSha256"/> is the hex SHA-256 of that draft.
/// <paramref name="Pairs"/> is the durable list of every pair of the recording, unknown answers too. A file without it counts <paramref name="Items"/>.</summary>
public sealed record AnswersFile(string DraftSha256, IReadOnlyList<AnswerItem> Items, IReadOnlyList<AnswerItem>? Pairs = null);

/// <summary>Ports step 3 and the save of cli.py _run: wait for answers, integrate them, strip coordinates, write output.md.</summary>
public sealed class FinalizeStep(IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options, IStepSettingsStore settings) : IPipelineStep
{
    public const string OutputArtifact = "output.md";
    public const string LegacyOutputArtifact = "summary.md";
    public const string AnswersArtifact = "answers.json";
    public const int PromptVersion = 3;
    public const string IntegrateRequest = "Integrate the answers on stdin into the summary. Follow the system prompt.";

    /// <summary>The system text of integrate_answers (summarizer.py), plus the warning rules of #558 and #609.</summary>
    public const string IntegratePrompt =
        "You are a meeting summary editor. You will receive a meeting summary that contains " +
        "a 'Clarification Questions' section, along with answers to some or all questions. " +
        "Integrate each supplied answer into the relevant sections of the summary. An answer also " +
        "replaces the matching warning in the text (for example 'Owner unclear — needs confirmation', " +
        "in any language) at every item that the question covers: write the owner, deadline or decision " +
        "there and leave no warning. When an answer does not settle the point (for example only 'No' to " +
        "a suggested owner), keep the warning without the rejected suggestion. When an answer settles " +
        "a point, also remove an action that only had to find out or confirm that point, and the " +
        "question about that action. An open question keeps its warning. Apart from " +
        "the question about such a removed action, remove only the questions that received an answer " +
        "and preserve unanswered questions in the Clarification Questions section; remove the section only when no unanswered questions remain. Return the " +
        "complete updated summary in the same Markdown format. Preserve the language of the current " +
        "summary and do not translate it, regardless of the language used in the answers. " +
        "Do not add commentary — return only the updated summary.";

    public string Name => PipelineSteps.Finalize;

    public RecordingState RunningState => RecordingState.Finalizing;

    public static string DraftHash(byte[] draft) => Convert.ToHexString(SHA256.HashData(draft));

    public async Task<string> Fingerprint(StepContext ctx)
    {
        var draft = await StepArtifacts.TryReadFirst(ctx, OutputStep.DraftArtifact, OutputStep.LegacyDraftArtifact) ?? throw new PipelineFailure(FailureCode.Internal, $"{OutputStep.DraftArtifact} is missing.");
        var answers = await Read(ctx, AnswersArtifact) ?? [];
        var model = (await settings.Get(ctx.Recording.Tenant, PipelineSteps.Output, ctx.Ct)).Model;
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
            $"{DraftHash(draft)}|{DraftHash(answers)}|{model}|{PromptVersion}")));
    }

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        var draftBytes = await StepArtifacts.TryReadFirst(ctx, OutputStep.DraftArtifact, OutputStep.LegacyDraftArtifact) ?? throw new PipelineFailure(FailureCode.Internal, $"{OutputStep.DraftArtifact} is missing.");
        var draft = OutputText.RemoveOptions(Encoding.UTF8.GetString(draftBytes));
        var questions = OutputText.ExtractQuestions(draft);
        string final;
        if (questions.Count == 0) final = OutputText.RemoveQuestionsSection(draft);
        else
        {
            // Integration uses the answers of this draft only; earlier pairs reach a new draft through the Output step.
            var answers = await LoadAnswers(ctx, DraftHash(draftBytes));
            if (answers is null) return new StepResult(OutputStep.DraftArtifact, RecordingState.AwaitingAnswers);
            final = answers.Items.Count == 0 ? draft : await Integrate(ctx, draft, answers.Items);
        }

        // The quality section goes first: a question marker ends it, and the readable text has no marker.
        final = OutputText.RemoveCoordinates(OutputText.MakeQuestionsReadable(OutputText.RemoveQualitySection(final)));
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, OutputArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(final)), ctx.Ct);
        return new StepResult(OutputArtifact);
    }

    private async Task<string> Integrate(StepContext ctx, string draft, IReadOnlyList<AnswerItem> items)
    {
        var tenant = ctx.Recording.Tenant;
        var token = await connections.Get(tenant, ctx.Ct) is null ? null : await connections.UnprotectToken(tenant, ctx.Ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = (await settings.Get(tenant, PipelineSteps.Output, ctx.Ct)).Model;
        var answersText = string.Join("\n", items.Select((a, i) => $"{i + 1}. Q: {a.Question}\n   A: {a.Answer}"));
        var reply = await claude.Ask(PipelineSteps.Finalize, IntegratePrompt, IntegrateRequest, model,
            $"## Current Summary\n\n{draft}\n\n## Answers to Clarification Questions\n\n{answersText}", token, options.Value.OutputTimeout, ctx.Ct);
        // shortcut: no continuation of a truncated reply, port _request_completion continue_on_length when a real meeting hits it
        if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The integrated summary reply was cut off.");
        return reply.Text;
    }

    private static async Task<AnswersFile?> LoadAnswers(StepContext ctx, string draftHash)
    {
        var bytes = await Read(ctx, AnswersArtifact);
        if (bytes is null) return null;
        try
        {
            var file = JsonSerializer.Deserialize<AnswersFile>(bytes);
            return file is { Items: not null } && string.Equals(file.DraftSha256, draftHash, StringComparison.OrdinalIgnoreCase) ? file : null;
        }
        catch (JsonException) { return null; } // A damaged file counts as no answers.
    }

    private static Task<byte[]?> Read(StepContext ctx, string name) => StepArtifacts.TryRead(ctx, name);
}
