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
public sealed class CorrectStep(IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options) : IPipelineStep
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

    public async Task<string> Fingerprint(StepContext ctx)
    {
        var connection = await connections.Get(ctx.Recording.Tenant, ctx.Ct);
        return ComputeFingerprint(await ReadRaw(ctx), connection?.Model ?? "");
    }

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
        var fingerprint = ComputeFingerprint(rawBytes, connection.Model);
        var chunks = TranscriptCorrection.Split(TranscriptCorrection.Number(raw));
        var state = await LoadState(ctx, fingerprint, chunks.Count);

        for (var i = state.Chunks.Count; i < chunks.Count; i++)
        {
            state.Chunks.Add(await TranscriptCorrection.CorrectChunk(chunks[i], (stdin, ct) => claude.Ask(SystemPrompt, Request, connection.Model, stdin, token, options.Value.ClaudeTimeout, ct), ctx.Ct));
            await Write(ctx, StateArtifact, state);
        }

        var corrections = new CorrectionsFile(state.Chunks.SelectMany(c => c.Changes).ToList(), state.Chunks.SelectMany(c => c.Skipped).ToList());
        await Write(ctx, CorrectionsArtifact, corrections);
        var text = TranscriptCorrection.Unnumber(state.Chunks.SelectMany(c => c.Lines), raw.EndsWith('\n'));
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, CorrectedArtifact, new MemoryStream(new UTF8Encoding(false).GetBytes(text)), ctx.Ct);
        return new StepResult(CorrectedArtifact);
    }

    private static async Task<byte[]> ReadRaw(StepContext ctx)
    {
        await using var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, TranscribeStep.TranscriptArtifact, ctx.Ct)
            ?? throw new PipelineFailure(FailureCode.Internal, $"{TranscribeStep.TranscriptArtifact} is missing.");
        var m = new MemoryStream();
        await s.CopyToAsync(m, ctx.Ct);
        return m.ToArray();
    }

    private static async Task<CorrectionState> LoadState(StepContext ctx, string fingerprint, int chunkCount)
    {
        await using var s = await ctx.Artifacts.OpenRead(ctx.Recording.Tenant, ctx.Recording.Id, StateArtifact, ctx.Ct);
        if (s is not null)
        {
            try
            {
                var state = await JsonSerializer.DeserializeAsync<CorrectionState>(s, cancellationToken: ctx.Ct);
                if (state is { Chunks: not null } && state.Fingerprint == fingerprint && state.Chunks.Count <= chunkCount) return state;
            }
            catch (JsonException) { } // A damaged state is discarded.
        }
        return new CorrectionState(fingerprint, []);
    }

    private static Task Write<T>(StepContext ctx, string name, T value) =>
        ctx.Artifacts.Write(ctx.Recording.Tenant, ctx.Recording.Id, name, new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(value)), ctx.Ct);
}
