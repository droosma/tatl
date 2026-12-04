using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record AnswerItem(string Question, string Answer);

/// <summary>The contract with the host: the owner's answers to one draft. <paramref name="DraftSha256"/> is the hex SHA-256 of that draft.</summary>
public sealed record AnswersFile(string DraftSha256, IReadOnlyList<AnswerItem> Items);

/// <summary>Ports step 3 and the save of cli.py _run: wait for answers, integrate them, strip coordinates, write summary.md.</summary>
public sealed class FinalizeStep(IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options) : IPipelineStep
{
    public const string SummaryArtifact = "summary.md";
    public const string AnswersArtifact = "answers.json";
    public const int PromptVersion = 1;
    public const string IntegrateRequest = "Integrate the answers on stdin into the summary. Follow the system prompt.";

    /// <summary>The system text of integrate_answers (summarizer.py), word for word.</summary>
    public const string IntegratePrompt =
        "You are a meeting summary editor. You will receive a meeting summary that contains " +
        "a 'Clarification Questions' section, along with answers to some or all questions. " +
        "Integrate each supplied answer into the relevant sections of the summary. Remove only " +
        "the questions that received an answer. Preserve unanswered questions in the Clarification " +
        "Questions section; remove the section only when no unanswered questions remain. Return the " +
        "complete updated summary in the same Markdown format. Preserve the language of the current " +
        "summary and do not translate it, regardless of the language used in the answers. " +
        "Do not add commentary — return only the updated summary.";

    public string Name => PipelineSteps.Finalize;

    public RecordingState RunningState => RecordingState.Finalizing;

    public static string DraftHash(byte[] draft) => Convert.ToHexString(SHA256.HashData(draft));

    public async Task<string> Fingerprint(StepContext ctx)
    {
        var draft = await Read(ctx, SummarizeStep.DraftArtifact) ?? throw new PipelineFailure(FailureCode.Internal, $"{SummarizeStep.DraftArtifact} is missing.");
        var answers = await Read(ctx, AnswersArtifact) ?? [];
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
            $"{DraftHash(draft)}|{DraftHash(answers)}|{options.Value.SummaryModel}|{PromptVersion}")));
    }

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        var draftBytes = await Read(ctx, SummarizeStep.DraftArtifact) ?? throw new PipelineFailure(FailureCode.Internal, $"{SummarizeStep.DraftArtifact} is missing.");
        var draft = Encoding.UTF8.GetString(draftBytes);
        var questions = SummaryText.ExtractQuestions(draft);
        string final;
        if (questions.Count == 0) final = SummaryText.RemoveQuestionsSection(draft);
        else
        {
            // shortcut: answers belong to one draft; a new draft (new transcript, model or prompt) asks again.
            var answers = await LoadAnswers(ctx, DraftHash(draftBytes));
            if (answers is null) return new StepResult(SummarizeStep.DraftArtifact, RecordingState.AwaitingAnswers);
            final = answers.Items.Count == 0 ? draft : await Integrate(ctx, draft, answers.Items);
        }

        final = SummaryText.RemoveCoordinates(final);
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, SummaryArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(final)), ctx.Ct);
        return new StepResult(SummaryArtifact);
    }

    private async Task<string> Integrate(StepContext ctx, string draft, IReadOnlyList<AnswerItem> items)
    {
        var tenant = ctx.Recording.Tenant;
        var token = await connections.Get(tenant, ctx.Ct) is null ? null : await connections.UnprotectToken(tenant, ctx.Ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = options.Value.SummaryModel;
        if (!ClaudeSettings.IsValidModel(model)) throw new PipelineFailure(FailureCode.Internal, $"Pipeline:SummaryModel '{model}' is not a valid model.");
        var answersText = string.Join("\n", items.Select((a, i) => $"{i + 1}. Q: {a.Question}\n   A: {a.Answer}"));
        var reply = await claude.Ask(IntegratePrompt, IntegrateRequest, model,
            $"## Current Summary\n\n{draft}\n\n## Answers to Clarification Questions\n\n{answersText}", token, options.Value.SummaryTimeout, ctx.Ct);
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

    private static async Task<byte[]?> Read(StepContext ctx, string name)
    {
        await using var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, name, ctx.Ct);
        if (s is null) return null;
        var m = new MemoryStream();
        await s.CopyToAsync(m, ctx.Ct);
        return m.ToArray();
    }
}
