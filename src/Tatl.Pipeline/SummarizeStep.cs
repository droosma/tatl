using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record SummarizeState(string Fingerprint, List<string> Ledgers, string? Draft, string? Audited);

/// <summary>Ports summarize() from the CLI without the correction part: ledgers, draft, audit. Each finished stage is kept in summarize.state.json, so a rerun never pays twice.</summary>
public sealed class SummarizeStep(IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options) : IPipelineStep
{
    public const string DraftArtifact = "summary.draft.md";
    public const string StateArtifact = "summarize.state.json";
    public const int PromptVersion = 1;
    public const string LedgerRequest = "Extract the fact ledger from the transcript chunk on stdin. Follow the system prompt.";
    public const string DraftRequest = "Write the meeting summary from the fact ledgers on stdin. Follow the system prompt.";
    public const string AuditRequest = "Audit the draft summary on stdin against the fact ledgers. Follow the system prompt.";

    public string Name => PipelineSteps.Summarize;

    public RecordingState RunningState => RecordingState.Summarizing;

    /// <summary>The CLI's prompt.md. The CLI reads it as text, so CRLF becomes LF.</summary>
    public static string DraftPrompt { get; } = ReadDraftPrompt().Replace("\r\n", "\n");

    private static string ReadDraftPrompt()
    {
        using var s = typeof(SummarizeStep).Assembly.GetManifestResourceStream("Tatl.Pipeline.Prompts.summary.md")!;
        return new StreamReader(s, Encoding.UTF8).ReadToEnd();
    }

    public async Task<string> Fingerprint(StepContext ctx) => ComputeFingerprint(await ReadCorrected(ctx), options.Value.SummaryModel);

    // The title is not part of it: the owner edits the title while the pipeline runs.
    public static string ComputeFingerprint(byte[] corrected, string model) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        $"{Convert.ToHexString(SHA256.HashData(corrected))}|{model}|{PromptVersion}|{SummaryText.ExtractionChunkChars}|{SummaryText.ChunkOverlapLines}")));

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        var token = await connections.Get(rec.Tenant, ctx.Ct) is null ? null : await connections.UnprotectToken(rec.Tenant, ctx.Ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = options.Value.SummaryModel;
        if (!ClaudeSettings.IsValidModel(model)) throw new PipelineFailure(FailureCode.Internal, $"Pipeline:SummaryModel '{model}' is not a valid model.");
        var timeout = options.Value.SummaryTimeout;

        var correctedBytes = await ReadCorrected(ctx);
        var fingerprint = ComputeFingerprint(correctedBytes, model);
        var chunks = TranscriptCorrection.Split(TranscriptCorrection.Number(Encoding.UTF8.GetString(correctedBytes)),
            SummaryText.ExtractionChunkChars, SummaryText.ChunkOverlapLines);
        var state = await LoadState(ctx, fingerprint, chunks.Count);
        var subject = string.IsNullOrEmpty(rec.Title) ? "" : $"**Subject/Agenda**: {rec.Title}\n\n";

        Task<ModelReply> Ask(string system, string request, string stdin) => claude.Ask(system, request, model, stdin, token, timeout, ctx.Ct);

        for (var i = state.Ledgers.Count; i < chunks.Count; i++)
        {
            state.Ledgers.Add(await ExtractLedger(chunks[i], subject, Ask));
            await Write(ctx, state);
        }

        var combined = string.Join("\n\n---\n\n", state.Ledgers.Select((l, i) => $"## Fact Ledger {i + 1}\n\n{l}"));
        if (state.Draft is null)
        {
            var reply = await Ask(DraftPrompt, DraftRequest, subject +
                "Produce the final meeting summary from these exhaustive fact ledgers. " +
                "Write it in the same language as the source transcript, represented by the ledgers; " +
                "if their language is mixed, use the dominant language. " +
                "Treat line-labelled evidence as authoritative internally, but do not reproduce " +
                $"transcript coordinates in the durable summary.\n\n{combined}");
            // shortcut: no continuation of a truncated reply, port _request_completion continue_on_length when a real meeting hits it
            if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The draft summary reply was cut off.");
            state = state with { Draft = reply.Text };
            await Write(ctx, state);
        }

        if (state.Audited is null)
        {
            var reply = await Ask(SummaryPrompts.Audit, AuditRequest,
                $"{subject}## Draft summary\n\n{state.Draft}\n\n## Source fact ledgers\n\n{combined}");
            // shortcut: no continuation of a truncated reply, port _request_completion continue_on_length when a real meeting hits it
            if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The audit reply was cut off.");
            state = state with { Audited = reply.Text };
            await Write(ctx, state);
        }

        await ctx.Artifacts.Write(rec.Tenant, rec.Id, DraftArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(state.Audited!)), ctx.Ct);
        return new StepResult(DraftArtifact);
    }

    private static async Task<string> ExtractLedger(IReadOnlyList<string> chunk, string subject, Func<string, string, string, Task<ModelReply>> ask)
    {
        var reply = await ask(SummaryPrompts.FactExtraction, LedgerRequest, $"{subject}## Transcript chunk\n\n{string.Join("\n", chunk)}");
        if (!reply.Truncated) return reply.Text;
        if (chunk.Count < 2) throw new PipelineFailure(FailureCode.ClaudeFailed, "A single transcript line gave a cut-off ledger.");
        var mid = chunk.Count / 2;
        var first = await ExtractLedger(chunk.Take(mid).ToList(), subject, ask);
        var second = await ExtractLedger(chunk.Skip(mid).ToList(), subject, ask);
        return $"### Sub-ledger 1\n\n{first}\n\n### Sub-ledger 2\n\n{second}";
    }

    private static async Task<byte[]> ReadCorrected(StepContext ctx)
    {
        await using var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, CorrectStep.CorrectedArtifact, ctx.Ct)
            ?? throw new PipelineFailure(FailureCode.Internal, $"{CorrectStep.CorrectedArtifact} is missing.");
        var m = new MemoryStream();
        await s.CopyToAsync(m, ctx.Ct);
        return m.ToArray();
    }

    private static async Task<SummarizeState> LoadState(StepContext ctx, string fingerprint, int chunkCount)
    {
        await using var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, StateArtifact, ctx.Ct);
        if (s is not null)
        {
            try
            {
                var state = await JsonSerializer.DeserializeAsync<SummarizeState>(s, cancellationToken: ctx.Ct);
                if (state is { Ledgers: not null } && state.Fingerprint == fingerprint && state.Ledgers.Count <= chunkCount) return state;
            }
            catch (JsonException) { } // A damaged state is discarded.
        }
        return new SummarizeState(fingerprint, [], null, null);
    }

    private static Task Write(StepContext ctx, SummarizeState state) =>
        ctx.Artifacts.Write(ctx.Recording.Tenant, ctx.Recording.Id, StateArtifact, new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(state)), ctx.Ct);
}
