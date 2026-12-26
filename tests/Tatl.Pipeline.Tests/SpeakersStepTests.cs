using System.Reflection;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using Xunit.Abstractions;

namespace Tatl.Pipeline.Tests;

public class SpeakersStepTests(ITestOutputHelper output)
{
    private static readonly TenantId Tenant = new("github", "1");
    private const string Transcript = "[Guest-1]: Hi, Ann here, I lead the project.\n[Guest-2]: Thanks Ann.\n[Guest-1]: Next topic.\n";

    private sealed class Connections : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) => Task.FromResult<ClaudeConnection?>(new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow));
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>("oauth-token-0123456789abcdef");
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private sealed class Cli(string reply) : IClaudeCli
    {
        public readonly List<string> Stdin = [];
        public Task<ClaudeCliResult> RunAsync(IReadOnlyList<string> arguments, string stdin, IReadOnlyDictionary<string, string> environment, TimeSpan timeout, CancellationToken ct)
        {
            Stdin.Add(stdin);
            return Task.FromResult(new ClaudeCliResult(0, JsonSerializer.Serialize(new { result = reply }), ""));
        }
    }

    private sealed class Artifacts : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public readonly Dictionary<string, byte[]> Files = [];
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".tmp");
    }

    private static (SpeakersStep step, StepContext ctx, Artifacts store, Cli cli) Setup(string reply, string[]? attendees = null, string transcript = Transcript)
    {
        var store = new Artifacts();
        store.Files["transcript.raw.txt"] = Encoding.UTF8.GetBytes(transcript);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", attendees ?? ["Ann", "Bob"], [], "nl-NL", RecordingState.Correcting, null);
        var cli = new Cli(reply);
        var step = new SpeakersStep(new InMemoryStepSettingsStore(), new Connections(), new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()), RecordingTitles.Of([]));
        return (step, new StepContext(rec, store, default), store, cli);
    }

    private const string Reply = """[{"label":"Guest-1","attendee":"Ann","reason":"says so"},{"label":"Guest-2","attendee":"Bob","reason":"guess"}]""";

    [Fact]
    public async Task Without_attendees_or_guest_labels_the_step_does_not_apply()
    {
        var (none, noneCtx, _, _) = Setup(Reply, attendees: []);
        Assert.False(await none.Applies(noneCtx));
        var (step, ctx, _, _) = Setup(Reply, transcript: "[Ann]: hi\n");
        Assert.False(await step.Applies(ctx));
    }

    [Fact]
    public async Task One_call_stores_the_proposal_and_waits_and_a_rerun_does_not_call_again()
    {
        var (step, ctx, store, cli) = Setup(Reply);
        Assert.True(await step.Applies(ctx));
        var result = await step.Run(ctx);
        Assert.Equal(RecordingState.AwaitingSpeakers, result.WaitIn);
        Assert.Single(cli.Stdin);
        Assert.Contains("- Ann", cli.Stdin[0]);
        Assert.Contains("Guest-2", cli.Stdin[0]);
        Assert.True(store.Files.ContainsKey(SpeakersStep.ProposalArtifact));

        Assert.Equal(RecordingState.AwaitingSpeakers, (await step.Run(ctx)).WaitIn);
        Assert.Single(cli.Stdin);
    }

    private static byte[] Wav(int seconds)
    {
        var data = seconds * 32000;
        var m = new MemoryStream();
        var w = new BinaryWriter(m);
        w.Write("RIFF"u8); w.Write(36 + data); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1);
        w.Write(16000); w.Write(32000); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(data);
        w.Write(new byte[data]);
        return m.ToArray();
    }

    private const string SpeechResponse = """{"phrases":[{"speaker":1,"offsetMilliseconds":0,"durationMilliseconds":5000,"text":"Hi, Ann here, I lead the project."},{"speaker":2,"offsetMilliseconds":5000,"durationMilliseconds":4000,"text":"Thanks Ann."},{"speaker":1,"offsetMilliseconds":9000,"durationMilliseconds":1000,"text":"Next topic."}]}""";

    [Fact]
    public async Task One_sample_clip_per_label_is_cut_before_waiting_and_a_rerun_cuts_no_more()
    {
        var (step, ctx, store, _) = Setup(Reply);
        store.Files[ArtifactNames.Wav] = Wav(12);
        store.Files[TranscribeStep.ResponseArtifact] = Encoding.UTF8.GetBytes(SpeechResponse);
        Assert.Equal(RecordingState.AwaitingSpeakers, (await step.Run(ctx)).WaitIn);
        Assert.Equal(["clip.speakers.1.wav", "clip.speakers.2.wav"], store.Files.Keys.Where(k => k.StartsWith("clip.")).Order());
        store.Files.Remove("clip.speakers.2.wav");
        await step.Run(ctx);
        Assert.False(store.Files.ContainsKey("clip.speakers.2.wav"));
    }

    [Fact]
    public async Task Without_the_audio_the_step_still_waits_and_cuts_nothing()
    {
        var (step, ctx, store, _) = Setup(Reply);
        store.Files[TranscribeStep.ResponseArtifact] = Encoding.UTF8.GetBytes(SpeechResponse);
        Assert.Equal(RecordingState.AwaitingSpeakers, (await step.Run(ctx)).WaitIn);
        Assert.DoesNotContain(store.Files.Keys, k => k.StartsWith("clip."));
    }

    [Fact]
    public async Task Saved_map_writes_the_named_transcript_and_the_chain_reads_it()
    {
        var (step, ctx, store, cli) = Setup(Reply);
        await step.Run(ctx);
        store.Files[SpeakersStep.MapArtifact] = Encoding.UTF8.GetBytes("""{"Guest-1":"Ann"}""");
        var result = await step.Run(ctx);
        Assert.Null(result.WaitIn);
        Assert.Equal(SpeakersStep.NamedArtifact, result.ArtifactName);
        Assert.StartsWith("[Ann]: Hi, Ann here", Encoding.UTF8.GetString(store.Files[SpeakersStep.NamedArtifact]));
        Assert.Single(cli.Stdin);
        Assert.Equal(SpeakersStep.NamedArtifact, (await TranscriptChain.Latest(ctx, new InMemoryStepSettingsStore())).Name);
    }

    [Fact]
    public async Task The_chain_skips_a_corrected_file_when_Correct_is_off_and_a_named_file_when_Speakers_does_not_apply()
    {
        var (_, ctx, store, _) = Setup(Reply);
        store.Files[CorrectStep.CorrectedArtifact] = Encoding.UTF8.GetBytes("[Guest-1]: corrected\n");
        store.Files[SpeakersStep.NamedArtifact] = Encoding.UTF8.GetBytes("[Ann]: named\n");
        Assert.Equal(SpeakersStep.NamedArtifact, (await TranscriptChain.Latest(ctx, new InMemoryStepSettingsStore())).Name);

        var noAttendees = ctx with { Recording = ctx.Recording with { Attendees = [] } };
        Assert.Equal(CorrectStep.CorrectedArtifact, (await TranscriptChain.Latest(noAttendees, new InMemoryStepSettingsStore())).Name);

        var correctOff = new InMemoryStepSettingsStore().Set(PipelineSteps.Correct, false, "sonnet");
        Assert.Equal(TranscribeStep.TranscriptArtifact, (await TranscriptChain.Latest(noAttendees, correctOff)).Name);
    }

    [Fact]
    public async Task Ask_gives_a_new_proposal_for_one_label_from_its_lines_only()
    {
        var (step, ctx, store, cli) = Setup(Reply);
        await step.Run(ctx);
        store.Files[SpeakersStep.AskArtifact] = Encoding.UTF8.GetBytes("""{"label":"Guest-2","lines":[2]}""");
        var second = new Cli("""[{"label":"Guest-2","attendee":"Ann","reason":"r"}]""");
        var again = new SpeakersStep(new InMemoryStepSettingsStore(), new Connections(), new ClaudeCall(second, NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()), RecordingTitles.Of([]));

        var result = await again.Run(ctx);

        Assert.Equal(RecordingState.AwaitingSpeakers, result.WaitIn);
        Assert.Single(second.Stdin);
        Assert.Contains("Thanks Ann.", second.Stdin[0]);
        Assert.DoesNotContain("Next topic", second.Stdin[0]);
        var proposal = JsonSerializer.Deserialize<List<SpeakerProposal>>(store.Files[SpeakersStep.ProposalArtifact])!;
        Assert.Equal("Ann", proposal.Single(p => p.Label == "Guest-2").Attendee);
        Assert.Equal("Ann", proposal.Single(p => p.Label == "Guest-1").Attendee);
        Assert.Empty(store.Files[SpeakersStep.AskArtifact]);

        await again.Run(ctx);
        Assert.Single(second.Stdin);
    }

    [Fact]
    public async Task A_pending_ask_changes_the_fingerprint_so_the_runner_does_not_skip_a_reopened_step()
    {
        var (step, ctx, store, _) = Setup(Reply);
        var before = await step.Fingerprint(ctx);
        store.Files[SpeakersStep.AskArtifact] = Encoding.UTF8.GetBytes("""{"label":"Guest-2","lines":[2]}""");
        Assert.NotEqual(before, await step.Fingerprint(ctx));
        store.Files[SpeakersStep.AskArtifact] = [];
        Assert.Equal(before, await step.Fingerprint(ctx));
    }

    [Fact]
    public async Task Unknown_attendee_becomes_null_and_non_json_fails()
    {
        var (step, ctx, store, _) = Setup("""[{"label":"Guest-1","attendee":"Zed","reason":"x"}]""");
        await step.Run(ctx);
        var proposal = JsonSerializer.Deserialize<List<SpeakerProposal>>(store.Files[SpeakersStep.ProposalArtifact])!;
        Assert.Null(proposal.Single().Attendee);

        var (bad, badCtx, _, _) = Setup("not json");
        var e = await Assert.ThrowsAsync<PipelineFailure>(() => bad.Run(badCtx));
        Assert.Equal(FailureCode.ClaudeFailed, e.Code);
    }

    [Fact]
    public async Task A_skip_without_an_earlier_name_writes_no_named_file_and_keeps_the_input_of_Output()
    {
        var (step, ctx, store, cli) = Setup(Reply);
        await step.Run(ctx);
        store.Files[SpeakersStep.MapArtifact] = Encoding.UTF8.GetBytes("{}");
        var result = await step.Run(ctx);
        Assert.True(result.Unchanged);
        Assert.Null(result.WaitIn);
        Assert.False(store.Files.ContainsKey(SpeakersStep.NamedArtifact));
        Assert.Single(cli.Stdin);
    }

    [Fact]
    public async Task A_skip_with_an_earlier_name_leaves_the_named_file_as_it_is()
    {
        var (step, ctx, store, _) = Setup(Reply);
        await step.Run(ctx);
        store.Files[SpeakersStep.MapArtifact] = Encoding.UTF8.GetBytes("""{"Guest-1":"Ann"}""");
        Assert.False((await step.Run(ctx)).Unchanged);
        var named = store.Files[SpeakersStep.NamedArtifact];
        Assert.True((await step.Run(ctx)).Unchanged); // the same map again: no new bytes
        Assert.Equal(named, store.Files[SpeakersStep.NamedArtifact]);
    }

    [Fact]
    public async Task New_proposals_ask_only_for_labels_without_a_name()
    {
        var (step, ctx, store, cli) = Setup(Reply);
        store.Files[SpeakersStep.MapArtifact] = Encoding.UTF8.GetBytes("""{"Guest-1":"Ann"}""");
        await step.Run(ctx);
        Assert.DoesNotContain("## Guest-1", cli.Stdin.Single());
        Assert.Contains("## Guest-2", cli.Stdin.Single());
    }

    private const string PartResponse = """{"phrases":[{"speaker":7,"offsetMilliseconds":0,"durationMilliseconds":5000,"text":"Hi"},{"speaker":8,"offsetMilliseconds":5000,"durationMilliseconds":4000,"text":"Thanks"}]}""";

    /// <summary>Artifacts per recording: a joined recording reads the folders of its parts.</summary>
    private sealed class Folders : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public readonly Dictionary<(Guid Id, string Name), byte[]> Files = [];
        public void Put(Guid id, string name, string text) => Files[(id, name)] = Encoding.UTF8.GetBytes(text);
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[(id, name)] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) =>
            Task.FromResult<Stream?>(t == Tenant && Files.TryGetValue((id, name), out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".tmp");
    }

    /// <summary>A repository that only answers Get, with the title of each known recording of the tenant.</summary>
    public class RecordingTitles : DispatchProxy
    {
        private Dictionary<Guid, string> titles = [];

        public static IRecordingRepository Of(Dictionary<Guid, string> titles)
        {
            var proxy = Create<IRecordingRepository, RecordingTitles>();
            ((RecordingTitles)(object)proxy).titles = titles;
            return proxy;
        }

        protected override object? Invoke(MethodInfo? method, object?[]? args) =>
            method?.Name == nameof(IRecordingRepository.Get) && args is [TenantId tenant, Guid id, _]
                ? Task.FromResult(tenant == Tenant && titles.TryGetValue(id, out var title)
                    ? new Recording(id, tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, title, [], [], "nl-NL", RecordingState.Done, null)
                    : null)
                : throw new NotSupportedException(method?.Name);
    }

    /// <summary>A joined recording of one part. The part names its speakers 7 and 8 after the given map.</summary>
    private static (SpeakersStep step, StepContext ctx, Folders store, Cli cli, Guid part) Joined(string partMap, string reply = Reply)
    {
        var part = Guid.NewGuid();
        var rec = new Recording(Guid.NewGuid(), Tenant, "joined.wav", "audio/wav", 1, DateTimeOffset.UtcNow, null, "t", ["Ann", "Bob"], [], "nl-NL", RecordingState.Correcting, null);
        var store = new Folders();
        store.Put(rec.Id, "transcript.raw.txt", Transcript);
        store.Put(rec.Id, TranscribeStep.ResponseArtifact, SpeechResponse);
        store.Files[(rec.Id, JoinManifest.Name)] = JoinManifest.Serialize([new JoinPart(part, 1, 0, 10_000)]);
        store.Put(part, TranscribeStep.ResponseArtifact, PartResponse);
        store.Put(part, SpeakersStep.MapArtifact, partMap);
        var cli = new Cli(reply);
        var step = new SpeakersStep(new InMemoryStepSettingsStore(), new Connections(), new ClaudeCall(cli, NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()),
            RecordingTitles.Of(new() { [part] = "Kickoff" }));
        return (step, new StepContext(rec, store, default), store, cli, part);
    }

    private static List<SpeakerProposal> Proposal(Folders store, StepContext ctx) =>
        JsonSerializer.Deserialize<List<SpeakerProposal>>(store.Files[(ctx.Recording.Id, SpeakersStep.ProposalArtifact)])!;

    [Fact]
    public async Task A_joined_recording_with_all_labels_matched_stores_the_proposal_without_a_Claude_call()
    {
        var (step, ctx, store, cli, _) = Joined("""{"Guest-7":"ann","Guest-8":"Bob"}""");

        Assert.Equal(RecordingState.AwaitingSpeakers, (await step.Run(ctx)).WaitIn);

        Assert.Empty(cli.Stdin);
        output.WriteLine(Encoding.UTF8.GetString(store.Files[(ctx.Recording.Id, SpeakersStep.ProposalArtifact)]));
        Assert.Equal([new("Guest-1", "Ann", "same speaker in Kickoff"), new("Guest-2", "Bob", "same speaker in Kickoff")], Proposal(store, ctx));
    }

    [Theory]
    [InlineData("""{"Guest-7":"Ann"}""")]
    [InlineData("""{"Guest-7":"Ann","Guest-8":"Zed"}""")] // Zed is no attendee of the joined recording
    public async Task Claude_gets_only_the_label_that_the_parts_do_not_name(string partMap)
    {
        var (step, ctx, store, cli, _) = Joined(partMap);

        await step.Run(ctx);

        Assert.DoesNotContain("## Guest-1", Assert.Single(cli.Stdin));
        Assert.Contains("## Guest-2", cli.Stdin[0]);
        Assert.Equal([new("Guest-1", "Ann", "same speaker in Kickoff"), new("Guest-2", "Bob", "guess")], Proposal(store, ctx));
    }

    [Fact]
    public async Task A_renamed_speaker_of_a_part_changes_the_fingerprint_and_the_proposal_without_asking_Claude_again()
    {
        var (step, ctx, store, cli, part) = Joined("""{"Guest-7":"Ann"}""");
        await step.Run(ctx);
        var before = await step.Fingerprint(ctx);
        await step.Run(ctx);
        Assert.Single(cli.Stdin);

        store.Put(part, SpeakersStep.MapArtifact, """{"Guest-7":"Bob"}""");
        Assert.NotEqual(before, await step.Fingerprint(ctx));
        Assert.Equal(RecordingState.AwaitingSpeakers, (await step.Run(ctx)).WaitIn);

        Assert.Equal([new("Guest-1", "Bob", "same speaker in Kickoff"), new("Guest-2", "Bob", "guess")], Proposal(store, ctx));
        Assert.Single(cli.Stdin);
    }

    [Fact]
    public async Task A_renamed_speaker_of_a_part_after_the_owner_saved_the_names_makes_no_new_proposal()
    {
        var (step, ctx, store, cli, part) = Joined("""{"Guest-7":"Ann"}""");
        await step.Run(ctx);
        store.Put(ctx.Recording.Id, SpeakersStep.MapArtifact, """{"Guest-1":"Ann","Guest-2":"Bob"}""");
        await step.Run(ctx);
        var proposal = Proposal(store, ctx);

        store.Put(part, SpeakersStep.MapArtifact, """{"Guest-7":"Bob"}""");

        Assert.Null((await step.Run(ctx)).WaitIn);
        Assert.Equal(proposal, Proposal(store, ctx));
        Assert.Single(cli.Stdin);
    }

    [Fact]
    public async Task A_removed_part_name_asks_Claude_for_that_label_only_and_ignores_an_answer_for_a_kept_label()
    {
        var (step, ctx, store, cli, part) = Joined("""{"Guest-7":"Ann"}""");
        await step.Run(ctx);

        store.Put(part, SpeakersStep.MapArtifact, "{}");
        await step.Run(ctx);

        Assert.Equal(2, cli.Stdin.Count);
        Assert.DoesNotContain("## Guest-2", cli.Stdin[1]);
        Assert.Equal([new("Guest-1", "Ann", "says so"), new("Guest-2", "Bob", "guess")], Proposal(store, ctx));
    }

    [Fact]
    public async Task Without_a_join_the_proposal_keeps_the_order_of_the_Claude_reply()
    {
        var (step, ctx, store, _) = Setup("""[{"label":"Guest-2","attendee":"Bob","reason":"r"},{"label":"Guest-1","attendee":"Ann","reason":"r"}]""");

        await step.Run(ctx);

        var proposal = JsonSerializer.Deserialize<List<SpeakerProposal>>(store.Files[SpeakersStep.ProposalArtifact], JsonSerializerOptions.Web)!;
        Assert.Equal(["Guest-2", "Guest-1"], proposal.Select(p => p.Label));
    }

    [Fact]
    public async Task A_part_without_names_is_skipped_and_Claude_gets_every_label()
    {
        var (step, ctx, store, cli, part) = Joined("{}");
        store.Files.Remove((part, SpeakersStep.MapArtifact));

        await step.Run(ctx);

        Assert.Contains("## Guest-1", Assert.Single(cli.Stdin));
        Assert.Contains("## Guest-2", cli.Stdin[0]);
    }
}
