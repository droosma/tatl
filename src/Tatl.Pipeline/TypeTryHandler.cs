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
    // One limit for the whole trial, under the 5 minute lease of SideRequestWorker: a second loop must not lease a request that still runs.
    public TimeSpan Limit { get; init; } = TimeSpan.FromMinutes(4);

    public string Kind => TypeTry.Kind;

    public async Task Handle(SideRequest request, Recording recording, CancellationToken ct)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(Limit);
        try { await Run(request, recording, limit.Token); }
        // The worker stops: ct is cancelled and the exception goes on. Else the limit ended the trial.
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new PipelineFailure(FailureCode.ClaudeUnavailable, "The trial took longer than its time limit.");
        }
    }

    private async Task Run(SideRequest request, Recording recording, CancellationToken ct)
    {
        var tenant = recording.Tenant;
        var ctx = new StepContext(recording, artifacts, ct);
        if (!await IsLive(ctx, request.Key)) return; // replaced, or the recording is gone
        var instructions = Encoding.UTF8.GetString(await StepArtifacts.TryRead(ctx, TypeTry.InstructionsArtifact) ?? []);

        var token = await tokens.Get(tenant, ct) is null ? null : await tokens.UnprotectToken(tenant, ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = (await settings.Get(tenant, PipelineSteps.Output, ct)).Model;
        Task<ModelReply> Ask(string system, string req, string stdin) => claude.Ask("type-try", system, req, model, stdin, token, Limit, ct);
        var subject = OutputStep.Header(recording);

        // Stored ledgers are used as they are, whatever their fingerprint: a trial shows the form of the text, and a small edit of the transcript does not matter.
        // Without ledgers they are made in memory and not stored.
        var ledgers = (await StepArtifacts.LoadState<OutputState>(ctx, OutputStep.StateArtifact, s => s.Ledgers is { Count: > 0 }))?.Ledgers;
        if (ledgers is null)
        {
            var (_, bytes) = await TranscriptChain.Latest(ctx, settings);
            ledgers = [];
            foreach (var chunk in TranscriptCorrection.Split(TranscriptCorrection.Number(Encoding.UTF8.GetString(bytes)), OutputText.ExtractionChunkChars, OutputText.ChunkOverlapLines))
                ledgers.Add(await OutputStep.ExtractLedger(chunk, subject, Ask));
        }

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
