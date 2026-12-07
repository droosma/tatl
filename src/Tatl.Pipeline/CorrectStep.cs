using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record CorrectionState(string Fingerprint, List<ChunkResult> Chunks);

public sealed record CorrectionsFile(IReadOnlyList<CorrectionChange> Changes, IReadOnlyList<int> Skipped);

/// <summary>Corrects transcript.raw.txt with one Claude call per chunk. Finished chunks are kept in correct.state.json, so a rerun never pays twice.</summary>
public sealed class CorrectStep(IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options, IStepSettingsStore settings) : IPipelineStep
{
    public const string CorrectedArtifact = "transcript.corrected.txt";
    public const string CorrectionsArtifact = "transcript.corrections.json";
    public const string StateArtifact = "correct.state.json";
    public const int PromptVersion = 1;
    public const string Request = "Correct the numbered transcript lines on stdin. Follow the system prompt.";

    // The CLI's _TRANSCRIPT_CORRECTION_PROMPT, word for word.
    public const string SystemPrompt = """
You are correcting a machine-generated meeting transcript
before it is summarized. Correct only high-confidence transcription mistakes using local
context, including obvious phonetic errors in names, products, technical terms, abbreviations,
and broken sentence fragments.

Hard requirements:
- Preserve the original language, meaning, tone, speaker attribution, and chronological order.
- Return only lines that require a correction, using the exact Lxxxx prefix and the complete
  corrected content for that line.
- Omit unchanged lines. If no lines require correction, return exactly NO_CORRECTIONS.
- Do not summarize, combine, split, sanitize, or add facts.
- Do not change names, numbers, commitments, decisions, or technical claims unless the correction
  is strongly supported by the surrounding context.
- Leave uncertain text unchanged rather than guessing.
- Return no heading, explanation, bullet marker, or code fence.
""";

    public string Name => PipelineSteps.Correct;

    public RecordingState RunningState => RecordingState.Correcting;

    public async Task<bool> Applies(StepContext ctx) => (await settings.Get(ctx.Recording.Tenant, PipelineSteps.Correct, ctx.Ct)).Enabled;

    public async Task<string> Fingerprint(StepContext ctx) =>
        ComputeFingerprint(await ReadRaw(ctx), (await settings.Get(ctx.Recording.Tenant, PipelineSteps.Correct, ctx.Ct)).Model);

    public static string ComputeFingerprint(byte[] raw, string model) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        $"{Convert.ToHexString(SHA256.HashData(raw))}|{model}|{PromptVersion}|{SystemPrompt}|{Request}|{TranscriptCorrection.ChunkChars}|{TranscriptCorrection.MaxSplitDepth}")));

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        var connection = await connections.Get(rec.Tenant, ctx.Ct);
        var token = connection is null ? null : await connections.UnprotectToken(rec.Tenant, ctx.Ct);
        if (connection is null || token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");

        var rawBytes = await ReadRaw(ctx);
        var raw = Encoding.UTF8.GetString(rawBytes);
        var model = (await settings.Get(rec.Tenant, PipelineSteps.Correct, ctx.Ct)).Model;
        var fingerprint = ComputeFingerprint(rawBytes, model);
        var chunks = TranscriptCorrection.Split(TranscriptCorrection.Number(raw));
        var state = await LoadState(ctx, fingerprint, chunks.Count);

        for (var i = state.Chunks.Count; i < chunks.Count; i++)
        {
            state.Chunks.Add(await TranscriptCorrection.CorrectChunk(chunks[i], (stdin, ct) => claude.Ask(PipelineSteps.Correct, SystemPrompt, Request, model, stdin, token, options.Value.ClaudeTimeout, ct), ctx.Ct));
            await Write(ctx, StateArtifact, state);
        }

        var corrections = new CorrectionsFile(state.Chunks.SelectMany(c => c.Changes).ToList(), state.Chunks.SelectMany(c => c.Skipped).ToList());
        // The web page reads camelCase keys.
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, CorrectionsArtifact, new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(corrections, WebJson)), ctx.Ct);
        var edits = await StepArtifacts.TryRead(ctx, CorrectedText.EditsArtifact) is { } editBytes ? ReadEdits(editBytes) : null;
        var text = CorrectedText.Build(raw, corrections.Changes, edits);
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, CorrectedArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(text)), ctx.Ct);
        return new StepResult(CorrectedArtifact);
    }

    /// <summary>Null for a damaged file: the owner edits are then ignored.</summary>
    public static EditsFile? ReadEdits(byte[] bytes)
    {
        try { return JsonSerializer.Deserialize<EditsFile>(bytes, new JsonSerializerOptions(JsonSerializerDefaults.Web)); }
        catch (JsonException) { return null; }
    }

    private static Task<byte[]> ReadRaw(StepContext ctx) => StepArtifacts.Read(ctx, TranscribeStep.TranscriptArtifact);

    private static async Task<CorrectionState> LoadState(StepContext ctx, string fingerprint, int chunkCount) =>
        await StepArtifacts.LoadState<CorrectionState>(ctx, StateArtifact, s => s.Chunks is not null && s.Fingerprint == fingerprint && s.Chunks.Count <= chunkCount)
        ?? new CorrectionState(fingerprint, []);

    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);

    private static Task Write<T>(StepContext ctx, string name, T value) => StepArtifacts.WriteJson(ctx, name, value);
}
