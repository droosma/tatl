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
public sealed class SpeakersStep(IStepSettingsStore settings, IClaudeConnectionStore connections, ClaudeCall claude, IOptions<PipelineOptions> options, IRecordingRepository recordings, ILogger<SpeakersStep>? log = null) : IPipelineStep
{
    public const string ProposalArtifact = "speakers.proposal.json";
    public const string AskArtifact = "speakers.ask.json";
    public const string MapArtifact = "speakers.json";
    public const string NamedArtifact = "transcript.named.txt";
    /// <summary>The state of the part names that the proposal of a joined recording was made from.</summary>
    public const string JoinStateArtifact = "speakers.join.json";
    private const string JoinReason = "same speaker in ";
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
        $"|{(await settings.Get(ctx.Recording.Tenant, PipelineSteps.Speakers, ctx.Ct)).Model}|{PromptVersion}|{SystemPrompt}" +
        // Nothing is added without join.json, so the fingerprint of every other recording stays as it was.
        (await JoinState(ctx) is { } join ? $"|{join}" : ""))));

    /// <summary>The hashes of the parts' speakers.json files in join order. Null for a recording without join.json.</summary>
    private static async Task<string?> JoinState(StepContext ctx)
    {
        if (await StepArtifacts.TryRead(ctx, JoinManifest.Name) is not { } manifest) return null;
        var hashes = new List<string>();
        foreach (var part in JoinManifest.Parse(manifest))
            hashes.Add(Hash(await StepArtifacts.TryRead(PartContext(ctx, part), MapArtifact) ?? []));
        return string.Join(',', hashes);
    }

    /// <summary>Reads the artifacts of a part, always in the tenant of the joined recording.</summary>
    private static StepContext PartContext(StepContext ctx, JoinPart part) => ctx with { Recording = ctx.Recording with { Id = part.RecordingId } };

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
        var existing = await LoadProposals(ctx);
        var join = await JoinState(ctx);
        // A part was renamed after the proposal. After the owner saved the names there is nothing to propose again.
        var stale = existing is not null && saved is null && join is not null
            && await StepArtifacts.LoadState<string>(ctx, JoinStateArtifact, state => state == join) is null;
        if (existing is null || stale)
        {
            // Labels that already have a name keep it: ask only for the others.
            var open = Speakers.GuestLabels(input).Intersect(SpeakerStart.Unnamed(Speakers.GuestLabels(input), saved ?? [], rec.Attendees)).ToList();
            var fromParts = join is null ? [] : (await ProposeFromParts(ctx)).Where(p => open.Contains(p.Label)).ToList();
            var matched = fromParts.Select(p => p.Label).ToHashSet();
            // Claude answered these before: do not ask again.
            var kept = (existing ?? []).Where(p => open.Contains(p.Label) && !matched.Contains(p.Label) && !p.Reason.StartsWith(JoinReason, StringComparison.Ordinal)).ToList();
            var ask = open.Except(matched).Except(kept.Select(p => p.Label)).ToList();
            var excerpts = ask.Select(label =>
                $"## {label}\n" + string.Join("\n---\n", Speakers.Pick(input, label, 0, 5).Select(e => string.Join("\n", e.Context.Select(l => $"[{l.Label}]: {l.Text}")))));
            List<SpeakerProposal> claudes = ask.Count == 0 ? [] : await Propose(ctx, $"## Attendees\n{Attendees(rec)}\n\n{string.Join("\n\n", excerpts)}");
            // A joined recording merges three sources: Claude may only answer the asked labels. Every other recording keeps Claude's reply as it is.
            var proposals = join is null ? claudes
                : [.. fromParts.Concat(kept).Concat(claudes.Where(p => ask.Contains(p.Label))).OrderBy(p => open.IndexOf(p.Label))];
            await StepArtifacts.WriteJson(ctx, ProposalArtifact, proposals);
            if (join is not null) await StepArtifacts.WriteJson(ctx, JoinStateArtifact, join);
            if (existing is null) await CutSamples(ctx, input);
            return new StepResult(ProposalArtifact, RecordingState.AwaitingSpeakers);
        }

        if (saved is null) return new StepResult(ProposalArtifact, RecordingState.AwaitingSpeakers);
        var named = Speakers.ApplyNames(input, new SpeakerMap(saved));
        var bytes = new UTF8Encoding(false).GetBytes(named);
        var earlier = await StepArtifacts.TryRead(ctx, NamedArtifact);
        // A first named file without a name would change the input of Output for nothing, and so would a rewrite with the same bytes.
        if (earlier is null && named == input) return new StepResult((await TranscriptChain.Input(ctx, settings)).Name, Unchanged: true);
        if (earlier is not null && earlier.AsSpan().SequenceEqual(bytes)) return new StepResult(NamedArtifact, Unchanged: true);
        await ctx.Artifacts.Write(rec.Tenant, rec.Id, NamedArtifact, new MemoryStream(bytes), ctx.Ct);
        return new StepResult(NamedArtifact);
    }

    /// <summary>A name for each label that a part names at the same moment. A part without a transcript or names is skipped.</summary>
    private async Task<List<SpeakerProposal>> ProposeFromParts(StepContext ctx)
    {
        var rec = ctx.Recording;
        if (await ReadPhrases(ctx) is not { } joined) return [];
        var parts = new List<(JoinPart Part, IReadOnlyList<Phrase> Phrases, IReadOnlyDictionary<string, string?> Names)>();
        var titles = new Dictionary<Guid, string>();
        foreach (var part in JoinManifest.Parse(await StepArtifacts.Read(ctx, JoinManifest.Name)))
        {
            var partCtx = PartContext(ctx, part);
            if (await recordings.Get(rec.Tenant, part.RecordingId, ctx.Ct) is not { } recording) continue;
            if (await ReadPhrases(partCtx) is not { } phrases || await StepArtifacts.LoadState<Dictionary<string, string?>>(partCtx, MapArtifact, _ => true) is not { } map) continue;
            // Only an attendee of the joined recording can be proposed, with the spelling of its list.
            var names = map.ToDictionary(p => p.Key, p => rec.Attendees.FirstOrDefault(a => string.Equals(a, p.Value, StringComparison.OrdinalIgnoreCase)));
            parts.Add((part, phrases, names));
            titles[part.RecordingId] = recording.Title;
        }

        return JoinNames.Match(joined, parts).Select(m => new SpeakerProposal(m.Key, m.Value.Name, JoinReason + titles[m.Value.Part.RecordingId])).ToList();
    }

    /// <summary>The phrases of speech.response.json, or null when it is missing or has no text.</summary>
    private static async Task<IReadOnlyList<Phrase>?> ReadPhrases(StepContext ctx)
    {
        if (await StepArtifacts.TryRead(ctx, TranscribeStep.ResponseArtifact) is not { } bytes) return null;
        try { return TranscriptFormatter.ParseResponse(Encoding.UTF8.GetString(bytes)); }
        catch (Exception e) when (e is JsonException or PipelineFailure) { return null; }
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
