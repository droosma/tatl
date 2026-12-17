using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

public sealed record SpeakerProposal(string Label, string? Attendee, string Reason);

/// <summary>The owner's request for a new proposal of one label, written by the host.</summary>
public sealed record SpeakerAsk(string Label, List<int> Lines);

/// <summary>Proposes an attendee name for each Guest label with one Claude call, waits for the owner's speakers.json, then writes the named transcript.</summary>
public sealed class SpeakersStep(IStepSettingsStore settings, IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options, ILogger<SpeakersStep>? log = null) : IPipelineStep
{
    public const string ProposalArtifact = "speakers.proposal.json";
    public const string AskArtifact = "speakers.ask.json";
    public const string MapArtifact = "speakers.json";
    public const string NamedArtifact = "transcript.named.txt";
    public const int PromptVersion = 1;
    public const string Request = "Match each Guest label to an attendee. Follow the system prompt.";

    public const string SystemPrompt = """
You identify the speakers of a meeting transcript. The transcript labels unknown speakers
Guest-1, Guest-2 and so on. You get the list of attendees and, for each label, excerpts of that speaker.

Rules:
- Match a label to an attendee only when the excerpts support it, for example when someone
  addresses the speaker by name or the speaker introduces themselves.
- Use an attendee name exactly as it is in the attendee list. Never invent a name.
- When the evidence is weak, use null as the attendee.
- Reply with only a JSON array, one object per label: [{"label":"Guest-1","attendee":"Ann","reason":"short reason"}].
- No code fence and no other text.
""";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public string Name => PipelineSteps.Speakers;

    public RecordingState RunningState => RecordingState.Correcting;

    public async Task<bool> Applies(StepContext ctx) =>
        (await settings.Get(ctx.Recording.Tenant, PipelineSteps.Speakers, ctx.Ct)).Enabled
        && ctx.Recording.Attendees.Count > 0
        && Speakers.GuestLabels(Encoding.UTF8.GetString(await ReadInput(ctx))).Count > 0;

    public Task<string> Fingerprint(StepContext ctx) => ComputeFingerprint(ctx, settings);

    /// <summary>Static so the host can compute the fingerprint for a recording with changed attendees.</summary>
    public static async Task<string> ComputeFingerprint(StepContext ctx, IStepSettingsStore settings) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        $"{Hash((await TranscriptChain.Input(ctx, settings)).Bytes)}|{string.Join(',', ctx.Recording.Attendees)}|{Hash(await StepArtifacts.TryRead(ctx, MapArtifact) ?? [])}|{Hash(await StepArtifacts.TryRead(ctx, AskArtifact) ?? [])}" +
        $"|{(await settings.Get(ctx.Recording.Tenant, PipelineSteps.Speakers, ctx.Ct)).Model}|{PromptVersion}|{SystemPrompt}")));

    public async Task<StepResult> Run(StepContext ctx)
    {
        var rec = ctx.Recording;
        var input = Encoding.UTF8.GetString(await ReadInput(ctx));

        if (await StepArtifacts.TryRead(ctx, AskArtifact) is { Length: > 0 } askBytes)
        {
            var ask = Deserialize<SpeakerAsk>(askBytes);
            var wanted = ask.Lines.ToHashSet();
            var lines = Speakers.Parse(input).Where(l => l.Label == ask.Label && wanted.Contains(l.Line)).ToList();
            var output = await StepArtifacts.TryRead(ctx, FinalizeStep.OutputArtifact);
            var stdin = $"## Attendees\n{Attendees(rec)}\n\n## {ask.Label}\n{string.Join("\n", lines.Select(l => $"[{l.Label}]: {l.Text}"))}" +
                (output is null ? "" : $"\n\n## Meeting summary\n{Encoding.UTF8.GetString(output)}");
            var fresh = await Propose(ctx, stdin);
            var current = await LoadProposals(ctx) ?? [];
            foreach (var p in fresh.Where(p => p.Label == ask.Label))
                current = [.. current.Where(c => c.Label != ask.Label), p];
            await StepArtifacts.WriteJson(ctx, ProposalArtifact, current);
            // shortcut: IArtifactStore cannot delete, so an empty file stands for "no ask"; add Delete when a store needs it.
            await ctx.Artifacts.Write(rec.Tenant, rec.Id, AskArtifact, new MemoryStream(), ctx.Ct);
            return new StepResult(ProposalArtifact, RecordingState.AwaitingSpeakers);
        }

        var saved = await StepArtifacts.TryRead(ctx, MapArtifact) is { } mapBytes ? Deserialize<Dictionary<string, string?>>(mapBytes) : null;
        if (await LoadProposals(ctx) is null)
        {
            // Labels that already have a name keep it: ask only for the others.
            var open = Speakers.GuestLabels(input).Intersect(SpeakerStart.Unnamed(Speakers.GuestLabels(input), saved ?? [], rec.Attendees)).ToList();
            var excerpts = open.Select(label =>
                $"## {label}\n" + string.Join("\n---\n", Speakers.Pick(input, label, 0, 5).Select(e => string.Join("\n", e.Context.Select(l => $"[{l.Label}]: {l.Text}")))));
            await StepArtifacts.WriteJson(ctx, ProposalArtifact, open.Count == 0 ? [] : await Propose(ctx, $"## Attendees\n{Attendees(rec)}\n\n{string.Join("\n\n", excerpts)}"));
            await CutSamples(ctx, input);
            return new StepResult(ProposalArtifact, RecordingState.AwaitingSpeakers);
        }

        if (saved is null) return new StepResult(ProposalArtifact, RecordingState.AwaitingSpeakers);
        var named = Speakers.ApplyNames(input, new SpeakerMap(saved));
        var bytes = new UTF8Encoding(false).GetBytes(named);
        var existing = await StepArtifacts.TryRead(ctx, NamedArtifact);
        // A first named file without a name would change the input of Output for nothing, and so would a rewrite with the same bytes.
        if (existing is null && named == input) return new StepResult((await TranscriptChain.Input(ctx, settings)).Name, Unchanged: true);
        if (existing is not null && existing.AsSpan().SequenceEqual(bytes)) return new StepResult(NamedArtifact, Unchanged: true);
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, NamedArtifact, new MemoryStream(bytes), ctx.Ct);
        return new StepResult(NamedArtifact);
    }

    /// <summary>One voice clip per label, so the naming page plays at once. A sample is a convenience: a failure only logs.</summary>
    private async Task CutSamples(StepContext ctx, string input)
    {
        var rec = ctx.Recording;
        try
        {
            await using var response = await ctx.Artifacts.OpenRead(rec.Tenant, rec.Id, TranscribeStep.ResponseArtifact, ctx.Ct);
            if (response is null) { log?.LogWarning("No speech.response.json: no voice samples for {Recording}.", rec.Id); return; }
            using var reader = new StreamReader(response, Encoding.UTF8);
            var spans = AudioClips.LineSpans(TranscriptFormatter.ParseResponse(await reader.ReadToEndAsync(ctx.Ct)));
            var lines = Speakers.Parse(input);
            foreach (var label in Speakers.GuestLabels(input))
                if (AudioClips.SampleLine(lines, spans, label) is { } line)
                    await ClipHandler.Cut(ctx.Artifacts, rec.Tenant, rec.Id, "speakers", line, ctx.Ct, spans);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log?.LogWarning(e, "Voice samples failed for {Recording}.", rec.Id);
        }
    }

    private async Task<List<SpeakerProposal>> Propose(StepContext ctx, string stdin)
    {
        var rec = ctx.Recording;
        var token = await connections.Get(rec.Tenant, ctx.Ct) is null ? null : await connections.UnprotectToken(rec.Tenant, ctx.Ct);
        if (token is null) throw new PipelineBlocked(FailureCode.ClaudeNotConfigured, "No Claude connection or token.");
        var model = (await settings.Get(rec.Tenant, PipelineSteps.Speakers, ctx.Ct)).Model;
        var reply = await claude.Ask(PipelineSteps.Speakers, SystemPrompt, Request, model, stdin, token, options.Value.ClaudeTimeout, ctx.Ct);
        return Parse(reply.Text, rec.Attendees);
    }

    /// <summary>A JSON array of {label, attendee, reason}. An attendee that is not in the list becomes null.</summary>
    public static List<SpeakerProposal> Parse(string text, IReadOnlyList<string> attendees)
    {
        var start = text.IndexOf('[');
        var end = text.LastIndexOf(']');
        try
        {
            if (start < 0 || end < start) throw new JsonException("No JSON array.");
            var items = JsonSerializer.Deserialize<List<SpeakerProposal>>(text[start..(end + 1)], Json) ?? throw new JsonException("Null reply.");
            return items.Where(p => p?.Label is not null).Select(p => p with
            {
                Attendee = attendees.FirstOrDefault(a => string.Equals(a, p.Attendee?.Trim(), StringComparison.OrdinalIgnoreCase)),
                Reason = p.Reason ?? "",
            }).ToList();
        }
        catch (JsonException e) { throw new PipelineFailure(FailureCode.ClaudeFailed, "The speaker reply is not valid JSON.", e); }
    }

    private static T Deserialize<T>(byte[] bytes)
    {
        try { return JsonSerializer.Deserialize<T>(bytes, Json) ?? throw new JsonException("null"); }
        catch (JsonException e) { throw new PipelineFailure(FailureCode.Internal, $"A speakers artifact is damaged ({typeof(T).Name}).", e); }
    }

    private static Task<List<SpeakerProposal>?> LoadProposals(StepContext ctx) =>
        StepArtifacts.LoadState<List<SpeakerProposal>>(ctx, ProposalArtifact, _ => true);

    private static string Attendees(Recording rec) => string.Join("\n", rec.Attendees.Select(a => $"- {a}"));

    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));

    /// <summary>The newest transcript without the named one.</summary>
    private async Task<byte[]> ReadInput(StepContext ctx) => (await TranscriptChain.Input(ctx, settings)).Bytes;
}
