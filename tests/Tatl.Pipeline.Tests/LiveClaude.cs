using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

/// <summary>Skips unless TATL_LIVE_CLAUDE=1. xunit 2.9.3 has no runtime skip, and a test that returns early would show as passed.</summary>
public sealed class LiveClaudeFactAttribute : FactAttribute
{
    public LiveClaudeFactAttribute()
    {
        if (Environment.GetEnvironmentVariable("TATL_LIVE_CLAUDE") != "1") Skip = "Set TATL_LIVE_CLAUDE=1 to run live Claude tests";
    }
}

/// <summary>The theory form of <see cref="LiveClaudeFactAttribute"/>.</summary>
public sealed class LiveClaudeTheoryAttribute : TheoryAttribute
{
    public LiveClaudeTheoryAttribute() => Skip = new LiveClaudeFactAttribute().Skip;
}

[Trait("Backend", "Claude")]
public sealed class LiveClaudeTests
{
    private static readonly TenantId Tenant = new("github", "1");

    /// <summary>The token comes from CLAUDE_CODE_OAUTH_TOKEN, else from ~/.config/tatl/claude.env. It is never printed.</summary>
    private static string Token()
    {
        var token = Environment.GetEnvironmentVariable("CLAUDE_CODE_OAUTH_TOKEN");
        if (string.IsNullOrWhiteSpace(token))
        {
            var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "tatl", "claude.env");
            if (File.Exists(file))
                token = File.ReadLines(file).Select(l => l.Split('=', 2))
                    .Where(p => p.Length == 2 && p[0].Trim() == "CLAUDE_CODE_OAUTH_TOKEN")
                    .Select(p => p[1].Trim().Trim('"')).FirstOrDefault();
        }
        return string.IsNullOrWhiteSpace(token)
            ? throw new Xunit.Sdk.XunitException("No Claude token. Set CLAUDE_CODE_OAUTH_TOKEN or add CLAUDE_CODE_OAUTH_TOKEN=... to ~/.config/tatl/claude.env.")
            : token;
    }

    private static readonly string Model = Environment.GetEnvironmentVariable("TATL_LIVE_CLAUDE_MODEL") is { Length: > 0 } m ? m : "haiku";

    private static Task<ClaudeCliResult> Call(string token, IReadOnlyDictionary<string, string> extra)
    {
        var environment = new Dictionary<string, string> { ["CLAUDE_CODE_OAUTH_TOKEN"] = token };
        foreach (var (k, v) in extra) environment[k] = v;
        var args = ClaudeCall.Arguments("Answer in plain text.", "Write a short paragraph about the sea.", Model);
        return new ProcessClaudeCli(new PipelineOptions().Claude).RunAsync(args, "", environment, TimeSpan.FromMinutes(3), default);
    }

    private sealed class Store(string raw) : IArtifactStore
    {
        public Task<IReadOnlyList<ArtifactFile>> List(TenantId t, Guid id, CancellationToken ct) => throw new NotSupportedException();
        public Task DeleteAll(TenantId t, Guid id, CancellationToken ct) => Task.CompletedTask;
        public Task DeletePrefix(TenantId t, Guid id, string prefix, CancellationToken ct) => Task.CompletedTask;
        public readonly Dictionary<string, byte[]> Files = new() { ["transcript.raw.txt"] = Encoding.UTF8.GetBytes(raw) };
        public Task Write(TenantId t, Guid id, string name, Stream c, CancellationToken ct) { var m = new MemoryStream(); c.CopyTo(m); Files[name] = m.ToArray(); return Task.CompletedTask; }
        public Task<Stream?> OpenRead(TenantId t, Guid id, string name, CancellationToken ct) => Task.FromResult<Stream?>(Files.TryGetValue(name, out var b) ? new MemoryStream(b) : null);
        public string LocalPath(TenantId t, Guid id, string name) => name;
        public string TempPath(TenantId t, Guid id, string name) => name + ".tmp";
    }

    private sealed class LiveTypes(OutputType type) : IOutputTypeReader
    {
        public Task<OutputType?> Get(TenantId t, Guid id, CancellationToken ct) => Task.FromResult<OutputType?>(type);
    }

    private sealed class Connection(string token) : IClaudeConnectionStore
    {
        public Task Save(TenantId t, string? p, CancellationToken ct) => Task.CompletedTask;
        public Task<ClaudeConnection?> Get(TenantId t, CancellationToken ct) => Task.FromResult<ClaudeConnection?>(new ClaudeConnection(t, "cdef", DateTimeOffset.UtcNow));
        public Task<string?> UnprotectToken(TenantId t, CancellationToken ct) => Task.FromResult<string?>(token);
        public Task Delete(TenantId t, CancellationToken ct) => Task.CompletedTask;
    }

    private static string[] Labels(string text) =>
        text.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(l => l[..(l.IndexOf("]:", StringComparison.Ordinal) + 2)]).ToArray();

    [LiveClaudeFact]
    public async Task Correct_step_keeps_lines_and_speakers_and_writes_the_change_list()
    {
        var raw = (await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Fixtures", "correct-sample.txt"))).Replace("\r\n", "\n");
        var store = new Store(raw);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Correcting, null);
        var step = new CorrectStep(new Connection(Token()), new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()), new InMemoryStepSettingsStore().Set(PipelineSteps.Correct, true, Model));

        var result = await step.Run(new StepContext(rec, store, default));

        Assert.Equal(CorrectStep.CorrectedArtifact, result.ArtifactName);
        var corrected = Encoding.UTF8.GetString(store.Files[CorrectStep.CorrectedArtifact]);
        Assert.Equal(raw.Split('\n').Length, corrected.Split('\n').Length);
        Assert.Equal(Labels(raw), Labels(corrected));

        // The upload step of claude-live.yml reads this directory only. The words that changed are not asserted.
        var dir = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "TestResults", "claude-live");
        Directory.CreateDirectory(dir);
        await File.WriteAllBytesAsync(Path.Combine(dir, "changes.json"), store.Files[CorrectStep.CorrectionsArtifact]);
    }

    [LiveClaudeFact]
    public async Task Output_and_finalize_write_an_output_with_the_headings_and_no_line_labels()
    {
        var raw = (await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Fixtures", "correct-sample.txt"))).Replace("\r\n", "\n");
        var store = new Store(raw);
        store.Files[CorrectStep.CorrectedArtifact] = Encoding.UTF8.GetBytes(raw);
        var type = new OutputType(Guid.NewGuid(), Tenant, "Meeting", OutputPrompts.MeetingType, DateTimeOffset.UtcNow);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Writing, null, TypeId: type.Id);
        var options = Options.Create(new PipelineOptions());
        var settings = new InMemoryStepSettingsStore().Set(PipelineSteps.Output, true, "haiku");
        var connection = new Connection(Token());
        var claude = new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance);
        var ctx = new StepContext(rec, store, default);

        // Each step throws unless every Claude call is a success. The 12 KB system prompt goes in as --system-prompt.
        await new OutputStep(connection, claude, options, new LiveTypes(type), settings).Run(ctx);
        var finalize = new FinalizeStep(connection, claude, options, settings);
        var result = await finalize.Run(ctx);
        if (result.WaitIn is not null)
        {
            var draft = store.Files[OutputStep.DraftArtifact];
            store.Files[FinalizeStep.AnswersArtifact] = JsonSerializer.SerializeToUtf8Bytes(new AnswersFile(FinalizeStep.DraftHash(draft), []));
            result = await finalize.Run(ctx);
        }

        Assert.Null(result.WaitIn);
        var draftText = Encoding.UTF8.GetString(store.Files[OutputStep.DraftArtifact]);
        var output = Encoding.UTF8.GetString(store.Files[FinalizeStep.OutputArtifact]);
        Assert.False(string.IsNullOrWhiteSpace(draftText));
        Assert.False(string.IsNullOrWhiteSpace(output));
        Assert.Contains("Attendees", output);
        Assert.Contains("Action Items", output);
        Assert.DoesNotMatch(@"L\d{4}", output);

        var dir = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "TestResults", "claude-live");
        Directory.CreateDirectory(dir);
        await File.WriteAllTextAsync(Path.Combine(dir, "output.md"), output);
        await File.WriteAllTextAsync(Path.Combine(dir, "questions.txt"), OutputText.ExtractQuestions(draftText).Count.ToString());
    }

    [LiveClaudeFact]
    public async Task An_answered_question_does_not_come_back_in_other_words()
    {
        var raw = "[Sanne]: Ik stuur de offerte aan Hendriks morgen.\n[Piet]: Nee, ik stuur de offerte aan Hendriks vrijdag.\n[Sanne]: Dan zien we wel wie het doet.\n";
        var store = new Store(raw);
        store.Files[CorrectStep.CorrectedArtifact] = Encoding.UTF8.GetBytes(raw);
        var type = new OutputType(Guid.NewGuid(), Tenant, "Meeting", OutputPrompts.MeetingType, DateTimeOffset.UtcNow);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Writing, null, TypeId: type.Id);
        var settings = new InMemoryStepSettingsStore().Set(PipelineSteps.Output, true, "haiku");
        var claude = new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance);
        var step = new OutputStep(new Connection(Token()), claude, Options.Create(new PipelineOptions()), new LiveTypes(type), settings);
        var ctx = new StepContext(rec, store, default);

        await step.Run(ctx);
        var asked = OutputText.ExtractQuestionItems(Encoding.UTF8.GetString(store.Files[OutputStep.DraftArtifact]));
        Assert.NotEmpty(asked); // the transcript has a clear conflict about who sends the offer
        Assert.All(asked, q => Assert.True(q.Options.Count is 0 or (>= 2 and <= 3), $"Options: {string.Join(" | ", q.Options)}"));

        store.Files[FinalizeStep.AnswersArtifact] = JsonSerializer.SerializeToUtf8Bytes(new AnswersFile("old", [],
            asked.Select(q => new AnswerItem(q.Question, "Piet sends the offer on Friday.")).ToList()));
        store.Files.Remove(OutputStep.StateArtifact); // the same input with new pairs would keep the draft: this run asks for a fresh one
        await step.Run(ctx);
        Assert.Empty(OutputText.ExtractQuestionItems(Encoding.UTF8.GetString(store.Files[OutputStep.DraftArtifact])));
    }

    [LiveClaudeTheory]
    [InlineData("Sroor en de testers")]
    [InlineData("unknown")]
    public async Task An_uncertain_owner_gives_a_question_and_the_answer_replaces_the_warning(string answer)
    {
        var raw = "[Sanne]: De regressietest voor de betaalmodule moet voor vrijdag gedraaid worden.\n" +
            "[Piet]: Misschien Sroor en de testers, maar dat weet ik niet zeker.\n" +
            "[Sanne]: Dat moeten we nog bevestigen. Ik stuur vandaag de notulen rond.\n";
        var store = new Store(raw);
        store.Files[CorrectStep.CorrectedArtifact] = Encoding.UTF8.GetBytes(raw);
        var type = new OutputType(Guid.NewGuid(), Tenant, "Meeting", OutputPrompts.MeetingType, DateTimeOffset.UtcNow);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Writing, null, TypeId: type.Id);
        var options = Options.Create(new PipelineOptions());
        var settings = new InMemoryStepSettingsStore().Set(PipelineSteps.Output, true, Model);
        var connection = new Connection(Token());
        var claude = new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance);
        var ctx = new StepContext(rec, store, default);

        await new OutputStep(connection, claude, options, new LiveTypes(type), settings).Run(ctx);
        var draft = store.Files[OutputStep.DraftArtifact];
        var asked = OutputText.ExtractQuestionItems(Encoding.UTF8.GetString(draft));
        var owner = asked.FirstOrDefault(q => q.Changes == "owner" && (q.Question.Contains("Sroor") || q.Options.Any(o => o.Contains("Sroor"))));
        Assert.True(owner is not null, Encoding.UTF8.GetString(draft));

        // As the host does: an unknown answer is not an item, so its question stays open.
        var items = OutputText.IsUnknownAnswer(answer) ? [] : new List<AnswerItem> { new(owner.Raw, $"The owner is {answer}.") };
        store.Files[FinalizeStep.AnswersArtifact] = JsonSerializer.SerializeToUtf8Bytes(new AnswersFile(FinalizeStep.DraftHash(draft), items));
        await new FinalizeStep(connection, claude, options, settings).Run(ctx);

        var output = Encoding.UTF8.GetString(store.Files[FinalizeStep.OutputArtifact]);
        // Columns of the Action Items table of type-meeting.md: "", #, Action, Status, Owner, Deadline, Priority, "".
        var actions = output.Split('\n').SkipWhile(l => !(l.StartsWith("## ") && l.Contains("Act", StringComparison.OrdinalIgnoreCase)))
            .Skip(1).TakeWhile(l => !l.StartsWith("## "))
            .Where(l => l.StartsWith('|')).Skip(2).Select(l => l.Split('|')).ToList();
        var owners = actions.Where(c => c[2].Contains("regressietest", StringComparison.OrdinalIgnoreCase)).Select(c => c[4]).ToList();
        Assert.True(owners.Count > 0, output);
        if (items.Count == 0) Assert.Contains(owners, o => o.Contains('⚠'));
        else
        {
            Assert.Contains(owners, o => o.Contains("Sroor"));
            Assert.DoesNotContain(owners, o => o.Contains('⚠'));
            // No row about finding out or confirming the owner is left.
            const string aboutOwner = @"bevestig|confirm|nagaan|na te gaan|uitzoek|uit te zoeken|achterha|navra|na te vragen|" +
                @"vaststel|vast te stellen|bepal|verifi|find out|determine|eigenaar|owner|\bwie\b|\bwho\b";
            Assert.False(actions.Any(c => Regex.IsMatch(c[2], aboutOwner, RegexOptions.IgnoreCase)), output);
        }
    }

    [LiveClaudeTheory]
    [InlineData("nl-NL", "[Sanne]: Kees regelt het budget voor het project.\n[Piet]: Koos zei gisteren dat het budget rond is.\n[Sanne]: Ik weet niet of Kees en Koos dezelfde persoon zijn.\n[Piet]: Ik ook niet, dat moeten we navragen.\n", "Ja", "Nee")]
    [InlineData("en-US", "[Ann]: Jon is handling the budget for the project.\n[Bob]: John said yesterday that the budget is approved.\n[Ann]: I don't know whether Jon and John are the same person.\n[Bob]: Neither do I, we have to check that.\n", "Yes", "No")]
    public async Task An_identity_doubt_gives_a_yes_no_question_in_the_transcript_language(string language, string raw, string yes, string no)
    {
        var store = new Store(raw);
        store.Files[CorrectStep.CorrectedArtifact] = Encoding.UTF8.GetBytes(raw);
        var type = new OutputType(Guid.NewGuid(), Tenant, "Meeting", OutputPrompts.MeetingType, DateTimeOffset.UtcNow);
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], language, RecordingState.Writing, null, TypeId: type.Id);
        var claude = new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance);
        var step = new OutputStep(new Connection(Token()), claude, Options.Create(new PipelineOptions()), new LiveTypes(type),
            new InMemoryStepSettingsStore().Set(PipelineSteps.Output, true, Model));

        await step.Run(new StepContext(rec, store, default));

        var asked = OutputText.ExtractQuestionItems(Encoding.UTF8.GetString(store.Files[OutputStep.DraftArtifact]));
        Assert.True(asked.Any(q => q.Options.Count >= 2 && q.Options[0] == yes && q.Options[1] == no),
            string.Join("\n", asked.Select(q => $"{q.Question} => {string.Join(" | ", q.Options)}")));
    }

    [LiveClaudeFact]
    public async Task Html_handler_makes_a_page_that_passes_prepare()
    {
        var md = Encoding.UTF8.GetBytes("# Weekly sync\n\n## Decisions\n\n- Ship on Friday.\n\n## Action Items\n\n- Ann sends the offer.\n");
        var store = new Store("");
        store.Files[FinalizeStep.OutputArtifact] = md;
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", [], [], "nl-NL", RecordingState.Done, null);
        var claude = new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance);
        var handler = new HtmlOutputHandler(claude, new Connection(Token()), new InMemoryStepSettingsStore().Set(PipelineSteps.Output, true, Model), store);

        await handler.Handle(new SideRequest(Guid.NewGuid(), Tenant, rec.Id, HtmlOutput.Kind, HtmlOutput.SourceHash(md)), rec, default);

        var html = Encoding.UTF8.GetString(store.Files[HtmlOutput.Artifact]);
        Assert.Contains(HtmlOutput.Csp, html);
        Assert.Contains("Action Items", html);
        var dir = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "TestResults", "claude-live");
        Directory.CreateDirectory(dir);
        await File.WriteAllTextAsync(Path.Combine(dir, "output.html"), html);
    }

    [LiveClaudeFact]
    public async Task Speakers_step_reply_parses()
    {
        var store = new Store("[Guest-1]: Hi, I am Ann and I lead the project.\n[Guest-2]: Thanks Ann, Bob here.\n");
        var rec = new Recording(Guid.NewGuid(), Tenant, "a.m4a", "audio/mp4", 1, DateTimeOffset.UtcNow, null, "t", ["Ann", "Bob"], [], "nl-NL", RecordingState.Correcting, null);
        var step = new SpeakersStep(new InMemoryStepSettingsStore(), new Connection(Token()), new ClaudeCall(new ProcessClaudeCli(new PipelineOptions().Claude), NullLogger<ClaudeCall>.Instance), Options.Create(new PipelineOptions()), SpeakersStepTests.RecordingTitles.Of([]));

        var result = await step.Run(new StepContext(rec, store, default));

        Assert.Equal(RecordingState.AwaitingSpeakers, result.WaitIn);
        Assert.NotEmpty(JsonSerializer.Deserialize<List<SpeakerProposal>>(store.Files[SpeakersStep.ProposalArtifact])!);
    }

    [LiveClaudeFact]
    public async Task Invalid_token_of_the_right_format_is_an_auth_failure()
    {
        Token(); // Fails with the missing-token message first, as the other live tests do.
        var result = ClaudeResult.Parse(await Call("sk-ant-oat01-" + new string('x', 80), new Dictionary<string, string>()));
        Assert.Equal(ClaudeResultKind.AuthFailure, result.Kind);
    }

    [LiveClaudeFact]
    public async Task Low_output_token_limit_reports_truncation()
    {
        var output = await Call(Token(), new Dictionary<string, string> { ["CLAUDE_CODE_MAX_OUTPUT_TOKENS"] = "20" });
        // The raw JSON is not secret (the token is not in it). It shows the real shape when this assert fails.
        var result = ClaudeResult.Parse(output);
        Assert.True(result is { Kind: ClaudeResultKind.Success, Truncated: true }, $"Kind {result.Kind}, detail {result.ErrorDetail}, stdout: {output.Stdout}");
    }

    [LiveClaudeFact]
    public async Task Installed_cli_has_the_pinned_version()
    {
        Token();
        var info = new ProcessStartInfo(new PipelineOptions().Claude, "--version") { RedirectStandardOutput = true };
        using var process = Process.Start(info)!;
        var version = (await process.StandardOutput.ReadToEndAsync()).Trim();
        await process.WaitForExitAsync();
        Assert.Equal(new PipelineOptions().ClaudeVersion, version.Split(' ')[0]);
    }
}
