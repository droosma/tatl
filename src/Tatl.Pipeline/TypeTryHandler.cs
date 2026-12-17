using System.Text;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>Names of the trial of an output type. Every artifact starts with <see cref="Prefix"/>: no output, draft or state lookup matches it.</summary>
public static class TypeTry
{
    public const string Kind = "type-try";
    public const string Prefix = "trial.";
    public const string KeyArtifact = Prefix + "key";                       // the key of the live trial: an older request finds it changed and stops
    public const string InstructionsArtifact = Prefix + "instructions.md";
    public const string OutputArtifact = Prefix + "output.md";
}

/// <summary>Writes the draft of a finished recording with the type text of the request. Skips the audit and the questions. Never touches the output, the state or the step records.</summary>
public sealed class TypeTryHandler(ClaudeCall claude, IClaudeConnectionStore tokens, IStepSettingsStore settings, IArtifactStore artifacts, IRecordingRepository recordings) : ISideRequestHandler
{
    private static readonly TimeSpan Timeout = TimeSpan.FromMinutes(4); // under the 5 minute lease of SideRequestWorker

    public string Kind => TypeTry.Kind;

    public async Task Handle(SideRequest request, Recording recording, CancellationToken ct)
    {
        var tenant = recording.Tenant;
        var ctx = new StepContext(recording, artifacts, ct);
        if (!await IsLive(ctx, request.Key)) return; // replaced, or the recording is gone
        var instructions = Encoding.UTF8.GetString(await StepArtifacts.TryRead(ctx, TypeTry.InstructionsArtifact) ?? []);

        var token = await tokens.Get(tenant, ct) is null ? null : await tokens.UnprotectToken(tenant, ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = (await settings.Get(tenant, PipelineSteps.Output, ct)).Model;
        Task<ModelReply> Ask(string system, string req, string stdin) => claude.Ask("type-try", system, req, model, stdin, token, Timeout, ct);

        var (inputName, bytes) = await TranscriptChain.Latest(ctx, settings);
        var chunks = TranscriptCorrection.Split(TranscriptCorrection.Number(Encoding.UTF8.GetString(bytes)), OutputText.ExtractionChunkChars, OutputText.ChunkOverlapLines);
        var subject = OutputStep.Header(recording);

        // The stored ledgers are valid when the fingerprint of the stored type text, model and transcript still matches. Else they are made again and kept in memory only.
        var state = await StepArtifacts.LoadState<OutputState>(ctx, OutputStep.StateArtifact, s => s.Ledgers is not null && s.Ledgers.Count == chunks.Count);
        var storedType = Encoding.UTF8.GetString(await StepArtifacts.TryRead(ctx, OutputStep.TypeArtifact) ?? []);
        List<string> ledgers = state is not null && state.Fingerprint == OutputStep.ComputeFingerprint(inputName, bytes, model, storedType, state.PairsKey ?? "")
            ? [.. state.Ledgers] : [];
        for (var i = ledgers.Count; i < chunks.Count; i++) ledgers.Add(await OutputStep.ExtractLedger(chunks[i], subject, Ask));

        var pairs = await AnswerPairs.Read(ctx);
        var combined = string.Join("\n\n---\n\n", ledgers.Select((l, i) => $"## Fact Ledger {i + 1}\n\n{l}"));
        var reply = await Ask(OutputPrompts.Compose(OutputPrompts.Base, instructions), OutputStep.DraftRequest,
            OutputStep.DraftInput(subject, combined, pairs.Count == 0 ? "" : AnswerPairs.Section(pairs)));
        if (reply.Truncated) throw new PipelineFailure(FailureCode.ClaudeFailed, "The trial reply was cut off.");

        // The recording can be deleted, or the trial replaced, during the call: write nothing then.
        if (!await IsLive(ctx, request.Key)) return;
        await artifacts.Write(tenant, recording.Id, TypeTry.OutputArtifact,
            new MemoryStream(new UTF8Encoding(false).GetBytes(OutputText.RemoveQuestionsSection(reply.Text))), ct);
    }

    private async Task<bool> IsLive(StepContext ctx, string key) =>
        await recordings.Get(ctx.Recording.Tenant, ctx.Recording.Id, ctx.Ct) is not null
        && await StepArtifacts.TryRead(ctx, TypeTry.KeyArtifact) is { } stored && Encoding.UTF8.GetString(stored) == key;
}
