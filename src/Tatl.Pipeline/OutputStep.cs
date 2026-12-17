using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record OutputState(string Fingerprint, List<string> Ledgers, string? Draft, string? Audited, string? PairsKey = null);

/// <summary>Ports summarize() from the CLI without the correction part: ledgers, draft, audit. Each finished stage is kept in output.state.json, so a rerun never pays twice.</summary>
public sealed class OutputStep(IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options, IOutputTypeReader types, IStepSettingsStore settings) : IPipelineStep
{
    public const string DraftArtifact = "output.draft.md";
    public const string LegacyDraftArtifact = "summary.draft.md";
    public const string TypeArtifact = "type.md";
    public const string StateArtifact = "output.state.json";
    // Stays 2 on purpose: the Options prompt line only adds to new drafts. A bump would outdate and rewrite finished recordings and waiting drafts.
    public const int PromptVersion = 2;
    public const string LedgerRequest = "Extract the fact ledger from the transcript chunk on stdin. Follow the system prompt.";
    public const string DraftRequest = "Write the meeting summary from the fact ledgers on stdin. Follow the system prompt.";
    public const string AuditRequest = "Audit the draft summary on stdin against the fact ledgers. Follow the system prompt.";

    public string Name => PipelineSteps.Output;

    public RecordingState RunningState => RecordingState.Writing;

    private async Task<OutputType?> ReadType(Recording rec, CancellationToken ct) =>
        rec.TypeId is { } id ? await types.Get(rec.Tenant, id, ct) : null;

    public async Task<string> Fingerprint(StepContext ctx)
    {
        var (name, bytes) = await TranscriptChain.Latest(ctx, settings);
        var model = (await settings.Get(ctx.Recording.Tenant, PipelineSteps.Output, ctx.Ct)).Model;
        var typeText = (await ReadType(ctx.Recording, ctx.Ct))?.Instructions ?? "";
        return ComputeFingerprint(name, bytes, model, typeText, await PairsKey(ctx, name, bytes, model, typeText));
    }

    /// <summary>Pairs change the fingerprint only for a new transcript, type or model. A saved state of the same input keeps its key, so answers to its draft do not rerun the step.</summary>
    /// The host uses it too, so a stored fingerprint and the current one come from one rule.
    public static async Task<string> PairsKey(StepContext ctx, string name, byte[] bytes, string model, string typeText)
    {
        var state = await StepArtifacts.LoadState<OutputState>(ctx, StateArtifact, s => s.Ledgers is not null);
        return state is not null && state.Fingerprint == ComputeFingerprint(name, bytes, model, typeText, state.PairsKey ?? "")
            ? state.PairsKey ?? "" : AnswerPairs.Hash(await AnswerPairs.Read(ctx));
    }

    /// <summary>The pairs key of the saved draft. Empty when the draft was made without pairs.</summary>
    public static async Task<string> DraftPairsKey(StepContext ctx) =>
        (await StepArtifacts.LoadState<OutputState>(ctx, StateArtifact, s => s.Ledgers is not null))?.PairsKey ?? "";

    /// <summary>The one hash of type text: the fingerprint and the host's outputOutdated both use it, on the UTF-8 bytes.</summary>
    public static string TypeHash(byte[] typeBytes) => Convert.ToHexString(SHA256.HashData(typeBytes));

    // The title is not part of it: the owner edits the title while the pipeline runs.
    public static string ComputeFingerprint(string inputName, byte[] input, string model, string typeText, string pairsKey = "") => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        $"{inputName}|{Convert.ToHexString(SHA256.HashData(input))}|{model}|{TypeHash(Encoding.UTF8.GetBytes(typeText))}|{PromptVersion}|{OutputText.ExtractionChunkChars}|{OutputText.ChunkOverlapLines}"
        + (pairsKey.Length == 0 ? "" : $"|{pairsKey}"))));

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        // No type, or a deleted one: wait for the owner before any Claude time is spent.
        if (await ReadType(rec, ctx.Ct) is not { } type) return new StepResult(DraftArtifact, RecordingState.AwaitingType);
        var token = await connections.Get(rec.Tenant, ctx.Ct) is null ? null : await connections.UnprotectToken(rec.Tenant, ctx.Ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = (await settings.Get(rec.Tenant, PipelineSteps.Output, ctx.Ct)).Model;
        var timeout = options.Value.OutputTimeout;

        var (inputName, correctedBytes) = await TranscriptChain.Latest(ctx, settings);
        var pairs = await AnswerPairs.Read(ctx);
        var pairsKey = await PairsKey(ctx, inputName, correctedBytes, model, type.Instructions);
        var fingerprint = ComputeFingerprint(inputName, correctedBytes, model, type.Instructions, pairsKey);
        var owner = pairs.Count == 0 ? "" : AnswerPairs.Section(pairs);
        var chunks = TranscriptCorrection.Split(TranscriptCorrection.Number(Encoding.UTF8.GetString(correctedBytes)),
            OutputText.ExtractionChunkChars, OutputText.ChunkOverlapLines);
        // The snapshot is stored before the first Claude call.
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, TypeArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(type.Instructions)), ctx.Ct);
        var draftPrompt = OutputPrompts.Compose(OutputPrompts.Base, type.Instructions);
        var state = await LoadState(ctx, fingerprint, chunks.Count, pairsKey);
        var subject = Header(rec);

        Task<ModelReply> Ask(string system, string request, string stdin) => claude.Ask(PipelineSteps.Output, system, request, model, stdin, token, timeout, ctx.Ct);

        for (var i = state.Ledgers.Count; i < chunks.Count; i++)
        {
            state.Ledgers.Add(await ExtractLedger(chunks[i], subject, Ask));
            await Write(ctx, state);
        }

        var combined = string.Join("\n\n---\n\n", state.Ledgers.Select((l, i) => $"## Fact Ledger {i + 1}\n\n{l}"));
        if (state.Draft is null)
        {
            var reply = await Ask(draftPrompt, DraftRequest, DraftInput(subject, combined, owner));
            // shortcut: no continuation of a truncated reply, port _request_completion continue_on_length when a real meeting hits it
            if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The draft summary reply was cut off.");
            state = state with { Draft = reply.Text };
            await Write(ctx, state);
        }

        if (state.Audited is null)
        {
            var reply = await Ask(OutputPrompts.Audit, AuditRequest,
                $"{subject}## Output type instructions\n\n{type.Instructions}\n\n## Draft summary\n\n{state.Draft}\n\n## Source fact ledgers\n\n{combined}{owner}");
            // shortcut: no continuation of a truncated reply, port _request_completion continue_on_length when a real meeting hits it
            if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The audit reply was cut off.");
            state = state with { Audited = reply.Text };
            await Write(ctx, state);
        }

        // The model may ask an answered question in other words; equal text is dropped here.
        var audited = pairs.Count == 0 ? state.Audited! : AnswerPairs.DropAnswered(state.Audited!, pairs);
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, DraftArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(audited)), ctx.Ct);
        foreach (var q in OutputText.ExtractQuestionItems(audited)) UsageMetrics.Count(UsageMetrics.QuestionsAsked, "kind", q.Kind);
        return new StepResult(DraftArtifact);
    }

    /// <summary>The header of every Claude call: the meeting date, then the title when there is one. Same date form as OutputFileName.</summary>
    internal static string Header(Recording rec) =>
        $"**Date**: {(rec.RecordedAt ?? rec.UploadedAt).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture)}\n\n"
        + (string.IsNullOrEmpty(rec.Title) ? "" : $"**Subject/Agenda**: {rec.Title}\n\n");

    /// <summary>The stdin of the draft call. The trial of an output type (<see cref="TypeTryHandler"/>) sends the same text.</summary>
    internal static string DraftInput(string subject, string combinedLedgers, string owner) => subject +
        "Produce the final meeting summary from these exhaustive fact ledgers. " +
        "Write it in the same language as the source transcript, represented by the ledgers; " +
        "if their language is mixed, use the dominant language. " +
        "Treat line-labelled evidence as authoritative internally, but do not reproduce " +
        $"transcript coordinates in the durable summary.\n\n{combinedLedgers}{owner}";

    internal static async Task<string> ExtractLedger(IReadOnlyList<string> chunk, string subject, Func<string, string, string, Task<ModelReply>> ask)
    {
        var reply = await ask(OutputPrompts.FactExtraction, LedgerRequest, $"{subject}## Transcript chunk\n\n{string.Join("\n", chunk)}");
        if (!reply.Truncated) return reply.Text;
        if (chunk.Count < 2) throw new PipelineFailure(FailureCode.ClaudeFailed, "A single transcript line gave a cut-off ledger.");
        var mid = chunk.Count / 2;
        var first = await ExtractLedger(chunk.Take(mid).ToList(), subject, ask);
        var second = await ExtractLedger(chunk.Skip(mid).ToList(), subject, ask);
        return $"### Sub-ledger 1\n\n{first}\n\n### Sub-ledger 2\n\n{second}";
    }

    private static async Task<OutputState> LoadState(StepContext ctx, string fingerprint, int chunkCount, string pairsKey) =>
        await StepArtifacts.LoadState<OutputState>(ctx, StateArtifact, s => s.Ledgers is not null && s.Fingerprint == fingerprint && s.Ledgers.Count <= chunkCount)
        ?? new OutputState(fingerprint, [], null, null, pairsKey);

    private static Task Write(StepContext ctx, OutputState state) => StepArtifacts.WriteJson(ctx, StateArtifact, state);
}
