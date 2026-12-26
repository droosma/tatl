using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Tatl.Adapters;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;
using tusdotnet.Stores;

namespace Tatl.Host;

/// <summary>Recording list, detail and metadata edit. The tenant comes from the login, never from the request.</summary>
public static class TatlRecordings
{
    public static void AddTatlRecordings(this WebApplicationBuilder builder)
    {
        TatlStorageOptions.AddTatlStorage(builder.Services, builder.Configuration);
        builder.Services.AddSingleton<IRecordingEvents, NoopRecordingEvents>();
        builder.Services.AddSingleton(sp => new TusDiskStore(TatlUploads.TusDir(sp)));
        builder.Services.AddSingleton(sp => new UploadSweeper(sp.GetRequiredService<TusDiskStore>(), TatlUploads.TusDir(sp), sp));
        builder.Services.AddHostedService<UploadSweepService>();
        if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 })
        {
            builder.Services.AddScoped<IRecordingRepository, PostgresRecordingRepository>();
            builder.Services.AddScoped<IRecordingJoins, PostgresRecordingJoins>();
            builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
            builder.Services.AddScoped<ISideRequestQueue, SideRequestQueue>();
            builder.Services.AddScoped<IStepStore, PostgresStepStore>();
            builder.Services.AddScoped<IRecordingEvents, QueueingRecordingEvents>();
        }
    }

    private static readonly Dictionary<string, string> Served = new()
    {
        [TranscribeStep.TranscriptArtifact] = "text/plain; charset=utf-8",
        [CorrectStep.CorrectedArtifact] = "text/plain; charset=utf-8",
        [SpeakersStep.NamedArtifact] = "text/plain; charset=utf-8",
        [CorrectStep.CorrectionsArtifact] = "application/json",
        [FinalizeStep.OutputArtifact] = "text/markdown; charset=utf-8",
        [FinalizeStep.LegacyOutputArtifact] = "text/markdown; charset=utf-8",
        [HtmlOutput.Artifact] = "text/html; charset=utf-8",
    };

    // The kind of transcript in the download name, in the place of the output type.
    private static readonly Dictionary<string, string> TranscriptKinds = new()
    {
        [TranscribeStep.TranscriptArtifact] = "transcript",
        [CorrectStep.CorrectedArtifact] = "transcript-corrected",
        [SpeakersStep.NamedArtifact] = "transcript-corrected-names",
    };

    public sealed record AnswersPost(IReadOnlyList<string?> Answers);
    public sealed record PartsPut(IReadOnlyList<int>? Parts);
    public sealed record JoinPost(IReadOnlyList<Guid> Ids);

    public sealed record SpeakersPost(Dictionary<string, string?>? Names);

    public sealed record ClipPost(string? Purpose, int? Line);

    public sealed record AskPost(string? Label, List<int>? Lines);

    public sealed record OutputPut(string? Text, string? BaseVersion);

    private const int MaxOutputBytes = 1024 * 1024;
    private const string OutputEditedReason = "output-edited";
    // One save at a time, so two saves on the same version cannot both pass. The host is one process.
    private static readonly SemaphoreSlim OutputSaves = new(1, 1);

    private const int MaxAnswerLength = 2000;
    private const int ExcerptPage = 5;
    private const int MaxAskLines = 20;
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);

    private static void MapSuggestions(WebApplication app, string name, Func<Suggestions, IReadOnlyList<Suggestion>> pick) =>
        app.MapGet($"/api/{name}", async (HttpContext context, [FromServices] IRecordingRepository repository) =>
        {
            var suggestions = await repository.Suggestions(Tenant(context), context.RequestAborted);
            context.Response.Headers.CacheControl = "no-store";
            return Results.Json(new Dictionary<string, object> { [name] = pick(suggestions) }, new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web));
        }).RequireAuthorization(TatlAuth.AllowedPolicy);

    public sealed record RenamePost(string? From, string? To);
    public sealed record DeletePost(string? Value);

    private static readonly RecordingState[] RunningStates = [RecordingState.Queued, RecordingState.Converting, RecordingState.Transcribing, RecordingState.Correcting, RecordingState.Writing, RecordingState.Finalizing];

    private static string NormalizeLabel(LabelKind kind, string? value)
    {
        var t = System.Text.RegularExpressions.Regex.Replace(value ?? "", @"\s+", " ").Trim();
        return kind == LabelKind.Tag ? t.ToLowerInvariant() : t;
    }

    /// <summary>The lists change in the repository. A stored Speakers fingerprint that matched before the change moves to the new attendee list, so the output is not "outdated". Recordings a worker may hold are left alone.</summary>
    private static async Task<IResult> ChangeLabel(HttpContext context, LabelKind kind, string value, string? to, IRecordingRepository repository,
        IArtifactStore artifacts, IStepStore? steps, IStepSettingsStore? settings)
    {
        var ct = context.RequestAborted;
        var tenant = Tenant(context);
        if (value.Length is 0) return Results.ValidationProblem(new Dictionary<string, string[]> { ["from"] = ["must be 1 to 50 characters."] });
        if (to is { } t && (t.Length is 0 or > 50)) return Results.ValidationProblem(new Dictionary<string, string[]> { ["to"] = ["must be 1 to 50 characters."] });
        var fixes = new List<(Recording Recording, StepRecord Stored, string After)>();
        if (steps is not null && settings is not null)
            foreach (var r in await repository.List(tenant, ct))
            {
                if (RunningStates.Contains(r.State) || Labels.Replace(r.Attendees, kind, value, to) is not { } next || kind != LabelKind.Attendee) continue;
                if (await steps.Get(tenant, r.Id, PipelineSteps.Speakers, ct) is not { } stored) continue;
                if (await SpeakersStep.ComputeFingerprint(new StepContext(r, artifacts, ct), settings) != stored.Fingerprint) continue;
                fixes.Add((r, stored, await SpeakersStep.ComputeFingerprint(new StepContext(r with { Attendees = next }, artifacts, ct), settings)));
            }
        var changed = to is null ? await repository.DeleteLabel(tenant, kind, value, ct) : await repository.RenameLabel(tenant, kind, value, to, ct);
        foreach (var (r, stored, after) in fixes) await steps!.Put(tenant, stored with { Fingerprint = after }, ct);
        return Results.Json(new { changed }, WebJson);
    }

    private static void MapLabelEdits(WebApplication app, string name, LabelKind kind)
    {
        app.MapPost($"/api/{name}/rename", (RenamePost post, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts,
            [FromServices] IStepStore? steps, [FromServices] IStepSettingsStore? settings) =>
            ChangeLabel(context, kind, NormalizeLabel(kind, post.From), NormalizeLabel(kind, post.To), repository, artifacts, steps, settings)).RequireAuthorization(TatlAuth.AllowedPolicy);
        app.MapPost($"/api/{name}/delete", (DeletePost post, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts,
            [FromServices] IStepStore? steps, [FromServices] IStepSettingsStore? settings) =>
            ChangeLabel(context, kind, NormalizeLabel(kind, post.Value), null, repository, artifacts, steps, settings)).RequireAuthorization(TatlAuth.AllowedPolicy);
    }

    public static void MapTatlRecordings(this WebApplication app)
    {
        MapLabelEdits(app, "attendees", LabelKind.Attendee);
        MapLabelEdits(app, "tags", LabelKind.Tag);
        MapSuggestions(app, "tags", s => s.Tags);
        MapSuggestions(app, "attendees", s => s.Attendees);

        var group = app.MapGroup("/api/recordings").RequireAuthorization(TatlAuth.AllowedPolicy);

        // The parts of a join are left out. A joined row carries their count as "parts".
        group.MapGet("", async (HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IRecordingJoins? joins) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            var recordings = await repository.List(tenant, ct);
            var hidden = joins is null ? null : await joins.AllParts(tenant, ct);
            var counts = joins is null ? null : await joins.JoinedCounts(tenant, ct);
            var json = JsonOptionsOf(context);
            return Results.Json(recordings.Where(r => hidden?.Contains(r.Id) != true)
                .OrderByDescending(r => r.RecordedAt ?? r.UploadedAt).ThenByDescending(r => r.UploadedAt)
                .Select(r =>
                {
                    var node = JsonSerializer.SerializeToNode(r, json)!.AsObject();
                    if (counts is not null && counts.TryGetValue(r.Id, out var count)) node["parts"] = count;
                    return node;
                }));
        });

        group.MapGet("/{id:guid}", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] IStepStore? steps, [FromServices] IOutputTypeRepository? types) =>
            await repository.Get(Tenant(context), id, context.RequestAborted) is { } recording
                ? await View(context, recording, artifacts, steps, types, context.RequestServices.GetService<IStepSettingsStore>()) : Results.NotFound());

        // Only the names in Served are downloadable. Any other name is 404, so no file name reaches the store from the URL.
        group.MapGet("/{id:guid}/artifacts/{name}", async (Guid id, string name, HttpContext context,
            [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts, [FromServices] IOutputTypeRepository? types) =>
        {
            var ct = context.RequestAborted;
            if (!Served.TryGetValue(name, out var contentType) || await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            var isOutput = name == FinalizeStep.OutputArtifact;
            // Recordings finished before the rename only have summary.md. The URL stays output.md.
            var stream = !isOutput ? await artifacts.OpenRead(recording.Tenant, id, name, ct)
                : await ReadOutput(recording, artifacts, ct) is { } shown ? new MemoryStream(shown.Utf8) : null;
            if (stream is null) return Results.NotFound();
            context.Response.Headers.XContentTypeOptions = "nosniff";
            if (TranscriptKinds.TryGetValue(name, out var kind)) return Results.File(stream, contentType, OutputFileName.Of(recording, kind, ".txt"));
            if (!isOutput && name != HtmlOutput.Artifact) return Results.File(stream, contentType, $"{recording.Title} {name}");
            if (name == HtmlOutput.Artifact) context.Response.Headers.ContentSecurityPolicy = $"{HtmlOutput.Csp}; sandbox";
            return Results.File(stream, contentType, OutputFileName.Of(recording, await TypeName(recording, types, ct), isOutput ? ".md" : ".html"));
        });

        // One zip with the current output of each listed recording. Other tenants, unknown ids and recordings without output are skipped silently.
        group.MapGet("/outputs.zip", async (HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] IOutputTypeRepository? types) =>
        {
            var ct = context.RequestAborted;
            var raw = context.Request.Query["id"];
            if (raw.Count is 0 or > MaxZipIds || raw.Any(v => !Guid.TryParse(v, out _))) return Results.BadRequest();
            var found = new List<(Recording Recording, string Name)>();
            var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var id in raw.Select(v => Guid.Parse(v!)).Distinct())
            {
                if (await repository.Get(Tenant(context), id, ct) is not { } recording
                    || !await Exists(recording, artifacts, ct, FinalizeStep.OutputArtifact, FinalizeStep.LegacyOutputArtifact)) continue;
                var stem = OutputFileName.Of(recording, await TypeName(recording, types, ct), "");
                var name = stem + ".md";
                for (var n = 2; !used.Add(name); n++) name = $"{stem} ({n}).md";
                found.Add((recording, name));
            }
            if (found.Count == 0) return Results.NotFound();
            context.Response.ContentType = "application/zip";
            context.Response.Headers.CacheControl = "no-store";
            context.Response.Headers.ContentDisposition = new System.Net.Http.Headers.ContentDispositionHeaderValue("attachment")
                { FileName = $"Tatl outputs {DateTime.UtcNow:yyyy-MM-dd}.zip" }.ToString();
            // ZipArchive writes synchronously when it closes. Kestrel refuses that unless this is set.
            context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpBodyControlFeature>()!.AllowSynchronousIO = true;
            using var zip = new System.IO.Compression.ZipArchive(context.Response.Body, System.IO.Compression.ZipArchiveMode.Create, leaveOpen: true);
            foreach (var (recording, name) in found)
            {
                if (await ReadOutput(recording, artifacts, ct) is not { } shown) continue;
                await using var entry = zip.CreateEntry(name).Open();
                await entry.WriteAsync(shown.Utf8, ct);
            }
            return Results.Empty;
        });

        // The reading pane. Same read as the download (CurrentOutput). No Claude call.
        group.MapGet("/{id:guid}/output-view", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await ReadOutput(recording, artifacts, ct) is not { } shown) return Results.NotFound();
            context.Response.Headers.CacheControl = "no-store";
            context.Response.Headers.XContentTypeOptions = "nosniff";
            return Results.Content(OutputMarkdown.Render(Encoding.UTF8.GetString(shown.Utf8)), "text/html; charset=utf-8");
        });

        // Stores the owner's version of the output. output.md stays as Tatl wrote it.
        group.MapPut("/{id:guid}/output", async (Guid id, OutputPut? body, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            var text = body?.Text?.ReplaceLineEndings("\n");
            if (string.IsNullOrWhiteSpace(text) || Encoding.UTF8.GetByteCount(text) > MaxOutputBytes) return Results.BadRequest();
            await OutputSaves.WaitAsync(ct);
            try
            {
                if (recording.State != RecordingState.Done || await ReadOutput(recording, artifacts, ct) is not { } shown || shown.Version != body!.BaseVersion
                    || !await CurrentOutput.Save(artifacts, recording.Tenant, id, text, ct)) return Results.Conflict();
            }
            finally { OutputSaves.Release(); }
            return Results.NoContent();
        });

        // Back to the text of Tatl.
        group.MapDelete("/{id:guid}/output/edit", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            await artifacts.DeletePrefix(recording.Tenant, id, CurrentOutput.EditedArtifact, ct);
            return Results.NoContent();
        });

        group.MapPost("/{id:guid}/output-html", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] ISideRequestQueue? queue) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await HtmlSourceHash(recording, artifacts, ct) is not { } hash) return Results.Conflict();
            if (await StoredSource(recording, artifacts, ct) == hash) return Results.Ok();
            if (queue is null) return Results.Conflict();
            await queue.Enqueue(recording.Tenant, id, HtmlOutput.Kind, hash, ct); // false: already live, still 202
            return Results.Accepted();
        });

        // Only a recording that failed as speech-truncated. The transcript comes from the stored response: no Azure call.
        group.MapPost("/{id:guid}/accept-transcript", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] IStepStore steps) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (recording.State != RecordingState.Failed || recording.FailureReason != FailureCode.SpeechTruncated.ToReason()) return Results.Conflict();
            return await TranscriptAcceptance.Accept(recording, artifacts, steps, repository, ct) ? Results.Ok(recording with { State = RecordingState.Done, FailureReason = null, FailureDetail = null }) : Results.Conflict();
        });

        group.MapPatch("/{id:guid}", async (Guid id, RecordingPatch patch, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] IStepStore? steps, [FromServices] IOutputTypeRepository? types, [FromServices] IStepSettingsStore? settings) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } current) return Results.NotFound();
            if (patch.Processed is not null && current.State != RecordingState.Done) return Results.Conflict();
            var errors = RecordingValidator.Validate(patch).ToList();
            if (patch.TypeId is { } typeId && (types is null || await types.Get(Tenant(context), typeId, ct) is null)) errors.Add("typeId: unknown type");
            if (errors.Count > 0)
                return Results.ValidationProblem(errors.GroupBy(e => e[..e.IndexOf(':')])
                    .ToDictionary(g => g.Key, g => g.Select(e => e[(e.IndexOf(':') + 2)..]).ToArray()));

            var tenant = Tenant(context);
            if (patch.Locales is { } l) patch = patch with { Locales = RecordingValidator.NormalizeLocales(l) };
            if (!await repository.UpdateMetadata(tenant, id, patch, ct)) return Results.NotFound();
            var updated = await repository.Get(tenant, id, ct);
            // Choosing a type is the Start button: it queues a recording that waits in AwaitingType.
            if (patch.TypeId is not null && updated?.State == RecordingState.AwaitingType && await repository.TryMarkQueuedForRetry(tenant, id, ct))
                updated = await repository.Get(tenant, id, ct);
            // The attendees are stored first. A start that fails or races never fails the save.
            if (patch.Attendees is not null && updated?.State == RecordingState.Done && await StartSpeakersOnSave(current.Attendees, updated, repository, artifacts, settings, ct))
                updated = await repository.Get(tenant, id, ct);
            return updated is not null ? await View(context, updated, artifacts, steps, types, settings) : Results.NotFound();
        });

        group.MapGet("/{id:guid}/questions", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (recording.State != RecordingState.AwaitingAnswers) return Results.Conflict();
            var (questions, transcript) = await ReadQuestions(recording, artifacts, ct);
            // The line is true only when the present draft was made with the pairs.
            var kept = await OutputStep.DraftPairsKey(new StepContext(recording, artifacts, ct)) is { Length: > 0 }
                ? AnswerPairs.Load(await ReadOptional(recording, FinalizeStep.AnswersArtifact, artifacts, ct)).Count(p => !OutputText.IsUnknownAnswer(p.Answer)) : 0;
            return Results.Ok(new
            {
                keptAnswers = kept,
                questions = questions.Select(q => new
                {
                    text = q.Question, why = q.Why, kind = q.Kind, changes = q.Changes, lines = q.Lines, options = q.Options,
                    context = OutputText.QuestionContext(string.Join(' ', q.Lines.Select(n => $"L{n}")), transcript).Select(c => new { line = c.Line, text = c.Text }),
                }),
            });
        });

        group.MapPost("/{id:guid}/answers", async (Guid id, AnswersPost post, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, ct) is not { } recording) return Results.NotFound();
            if (recording.State != RecordingState.AwaitingAnswers) return Results.Conflict();
            var answers = post.Answers ?? [];
            if (answers.Any(a => a?.Length > MaxAnswerLength)) return Results.BadRequest();
            var draft = await ReadAll(recording, OutputStep.DraftArtifact, artifacts, ct, OutputStep.LegacyDraftArtifact);
            var transcript = Encoding.UTF8.GetString(await ReadLatestTranscript(recording, artifacts, ct));
            var questions = OutputText.ExtractQuestions(Encoding.UTF8.GetString(draft));
            if (answers.Count != questions.Count) return Results.BadRequest();
            var items = questions.Zip(answers)
                .Where(p => !string.IsNullOrWhiteSpace(p.Second) && !OutputText.IsUnknownAnswer(p.Second))
                .Select(p => new AnswerItem(WithContext(p.First, transcript), p.Second!.Trim())).ToList();
            // The durable list keeps every earlier pair, unknown answers too; a skipped question is not an answer.
            var given = questions.Zip(answers).Where(p => !string.IsNullOrWhiteSpace(p.Second))
                .Select(p => new AnswerItem(OutputText.ExtractQuestionItems(p.First).FirstOrDefault()?.Question ?? p.First, p.Second!.Trim()));
            var pairs = AnswerPairs.Merge(AnswerPairs.Load(await ReadOptional(recording, FinalizeStep.AnswersArtifact, artifacts, ct)), given);
            await artifacts.Write(tenant, id, FinalizeStep.AnswersArtifact,
                new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(new AnswersFile(FinalizeStep.DraftHash(draft), items, pairs))), ct);
            var unknown = answers.Count(a => !string.IsNullOrWhiteSpace(a) && OutputText.IsUnknownAnswer(a));
            UsageMetrics.Count(UsageMetrics.QuestionsAnswered, "result", "answered", items.Count);
            UsageMetrics.Count(UsageMetrics.QuestionsAnswered, "result", "unknown", unknown);
            UsageMetrics.Count(UsageMetrics.QuestionsAnswered, "result", "skipped", answers.Count - items.Count - unknown);
            if (answers.Count > 0 && items.Count == 0 && unknown == 0) UsageMetrics.QuestionsSkipAll.Add(1);
            return await repository.TryMarkQueuedForRetry(tenant, id, ct) ? Results.Accepted() : Results.Conflict();
        });

        // Rows first, then the folder. A folder that does not go is logged: no endpoint reaches it without a row.
        group.MapDelete("/{id:guid}", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] ILogger<IArtifactStore> logger) =>
        {
            var tenant = Tenant(context);
            // Deleting a joined recording also removes its join rows in the same transaction, so its parts return to the list.
            if (!await repository.Delete(tenant, id, context.RequestAborted)) return Results.NotFound();
            try { await artifacts.DeleteAll(tenant, id, CancellationToken.None); }
            catch (Exception e) { logger.LogError(e, "Could not delete the artifact folder of recording {Recording}", id); }
            UsageMetrics.RecordingsDeleted.Add(1);
            return Results.NoContent();
        });

        // The final join order: every part number once. 400 when one is missing or unknown, 409 once conversion has started.
        group.MapPut("/{id:guid}/parts", async (Guid id, PartsPut put, HttpContext context, [FromServices] IRecordingRepository repository) =>
            await repository.SetPartOrder(Tenant(context), id, put?.Parts ?? [], context.RequestAborted) switch
            {
                PartOutcome.NotFound => Results.NotFound(),
                PartOutcome.WrongState => Results.Conflict(),
                PartOutcome.Ok => Results.NoContent(),
                _ => Results.BadRequest(),
            });

        // 202 when it queued the recording, 204 when it only set the flag.
        group.MapPost("/{id:guid}/confirm", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository) =>
            await repository.ConfirmDetails(Tenant(context), id, context.RequestAborted) switch
            {
                null => Results.NotFound(),
                true => Results.Accepted(),
                false => Results.NoContent(),
            });

        // Retry from Failed, from Done with an outdated transcript, or from a running state with no live job. A recording of another tenant is a 404.
        // A run can write a new output.md, which drops the owner's version: that needs ?replaceEdits=true.
        group.MapPost("/{id:guid}/retry", async (Guid id, bool? replaceEdits, HttpContext context,
            [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts,
            [FromServices] IStepStore? steps, [FromServices] IOutputTypeRepository? types, [FromServices] IStepSettingsStore? settings) =>
        {
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, context.RequestAborted) is not { } recording) return Results.NotFound();
            // A Done recording runs again only when its transcript or its type text changed since the snapshot, or it has no output yet.
            if (recording.State == RecordingState.Done && await Exists(recording, artifacts, context.RequestAborted, FinalizeStep.OutputArtifact, FinalizeStep.LegacyOutputArtifact)
                && !await TranscriptOutdated(recording, artifacts, steps, context.RequestAborted)
                && !await OutputOutdated(recording, artifacts, types, context.RequestAborted)
                && !await ChainOutdated(recording, artifacts, steps, types, settings, context.RequestAborted))
                return Results.Conflict();
            if (replaceEdits != true && await HasOwnerVersion(recording, artifacts, context.RequestAborted)) return OutputEdited();
            if (!await repository.TryMarkQueuedForRetry(tenant, id, context.RequestAborted)) return Results.Conflict();
            UsageMetrics.RecordingsRetried.Add(1);
            return Results.Accepted();
        });

        MapJoin(group);
        MapCorrections(group);
        MapSpeakers(group);
        MapClips(group);
    }

    /// <summary>Creates one recording from the converted audio of others and queues it. The parts stay as they are (DESIGN.md, joined recordings).</summary>
    private static void MapJoin(RouteGroupBuilder group) =>
        group.MapPost("/join", async (JoinPost post, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IRecordingJoins joins, [FromServices] IArtifactStore artifacts, [FromServices] ILogger<IArtifactStore> logger) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            var hidden = await joins.AllParts(tenant, ct);
            var joined = await joins.JoinedCounts(tenant, ct);
            var candidates = new List<JoinCandidate>();
            foreach (var partId in post.Ids ?? [])
            {
                if (await repository.Get(tenant, partId, ct) is not { } part) return Results.NotFound();
                await using var wav = await artifacts.OpenRead(tenant, partId, ArtifactNames.Wav, ct);
                candidates.Add(new JoinCandidate(part, wav?.Length ?? 0, hidden.Contains(partId) || joined.ContainsKey(partId)));
            }
            if (JoinPlan.Check(tenant, candidates) is { } refusal) return JoinRefused(refusal);

            var details = JoinPlan.Build(candidates);
            var byId = candidates.ToDictionary(c => c.Recording.Id);
            var manifest = new List<JoinPart>();
            long offset = 0;
            foreach (var partId in details.Order)
            {
                var duration = JoinPlan.DurationMs(byId[partId].WavBytes);
                manifest.Add(new JoinPart(partId, manifest.Count + 1, offset, duration));
                offset += duration;
            }

            // The copies are the joined recording's own files, so Convert joins them like any multi-file upload.
            const string FileName = "joined.wav", ContentType = "audio/wav";
            var recording = new Recording(Guid.NewGuid(), tenant, FileName, ContentType, byId[details.Order[0]].WavBytes,
                DateTimeOffset.UtcNow, details.RecordedAt, details.Title, details.Attendees, details.Tags, details.Locales,
                RecordingState.Uploaded, null, DetailsConfirmed: true, TypeId: details.TypeId);
            var complete = false;
            try
            {
                foreach (var part in manifest)
                {
                    await using var wav = await artifacts.OpenRead(tenant, part.RecordingId, ArtifactNames.Wav, ct);
                    if (wav is null) return Results.NotFound(); // deleted since the check
                    await artifacts.Write(tenant, recording.Id, ArtifactNames.Part(part.Number, FileName), wav, ct);
                }
                await artifacts.Write(tenant, recording.Id, JoinManifest.Name, new MemoryStream(JoinManifest.Serialize(manifest)), ct);
                await repository.Add(recording, ct);
                // The first AddPart also registers part 1 from the recording itself.
                foreach (var part in manifest.Skip(1))
                {
                    await repository.AddPart(tenant, recording.Id, part.Number, FileName, ContentType, byId[part.RecordingId].WavBytes, ct);
                    await repository.CompletePart(tenant, recording.Id, part.Number, ct);
                }
                try { await joins.Add(tenant, recording.Id, details.Order, ct); }
                catch (InvalidOperationException)
                {
                    // Another request joined or deleted a part since the check.
                    var taken = await joins.AllParts(tenant, ct);
                    if (details.Order.Any(taken.Contains)) return JoinRefused(JoinRefusal.Nested);
                    foreach (var partId in details.Order)
                        if (await repository.Get(tenant, partId, ct) is null) return Results.NotFound();
                    throw;
                }
                await repository.QueueUploaded(recording, ct);
                complete = true;
            }
            finally
            {
                // The delete also removes the join rows, so the parts return to the list.
                if (!complete) await DiscardJoin(tenant, recording.Id, repository, artifacts, logger);
            }

            return Results.Created($"/api/recordings/{recording.Id}", new { id = recording.Id });
        });

    private static IResult JoinRefused(JoinRefusal refusal) => Results.BadRequest(new
    {
        reason = refusal switch
        {
            JoinRefusal.TooFew => "too-few",
            JoinRefusal.NotConverted => "not-converted",
            JoinRefusal.Nested => "nested",
            JoinRefusal.TooLong => "too-long",
            _ => throw new InvalidOperationException($"No reason for {refusal}: the parts are loaded for the tenant."),
        },
    });

    /// <summary>Removes a half-made join. It logs and does not throw, so the first error stays the one that is reported.</summary>
    private static async Task DiscardJoin(TenantId tenant, Guid id, IRecordingRepository repository, IArtifactStore artifacts, ILogger logger)
    {
        try
        {
            await repository.Delete(tenant, id, CancellationToken.None);
            await artifacts.DeleteAll(tenant, id, CancellationToken.None);
        }
        catch (Exception e) { logger.LogError(e, "Could not remove the half-made joined recording {Recording}", id); }
    }

    public sealed record EditPut(string? After, bool Revert, IReadOnlyList<string?>? Checked = null, bool PutBack = false);

    private const int MaxEditChars = 2000;
    private const int MaxChecked = 20;
    private const int MaxCheckedChars = 200;

    // No job runs in these states, so the host may rewrite the transcripts.
    private static readonly RecordingState[] EditableStates =
        [RecordingState.Done, RecordingState.Failed, RecordingState.AwaitingSpeakers, RecordingState.AwaitingType,
         RecordingState.AwaitingAnswers, RecordingState.BlockedAuth, RecordingState.BlockedQuota];

    private static async Task<EditsFile?> ReadEdits(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        await ReadJson<EditsFile>(recording, CorrectedText.EditsArtifact, artifacts, ct);

    private static Task WriteText(Recording recording, string name, string text, IArtifactStore artifacts, CancellationToken ct) =>
        artifacts.Write(recording.Tenant, recording.Id, name, new MemoryStream(new UTF8Encoding(false).GetBytes(text)), ct);

    /// <summary>Owner edits of correction lines. Artifacts only, no Claude call. Edits file first, then corrected, then named.</summary>
    private static void MapCorrections(RouteGroupBuilder group)
    {
        group.MapGet("/{id:guid}/corrections", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording
                || await ReadJson<CorrectionsFile>(recording, CorrectStep.CorrectionsArtifact, artifacts, ct) is not { } corrections
                || await Exists(recording, artifacts, ct, TranscribeStep.TranscriptArtifact) is false) return Results.NotFound();
            var raw = Encoding.UTF8.GetString(await ReadAll(recording, TranscribeStep.TranscriptArtifact, artifacts, ct));
            context.Response.Headers.CacheControl = "no-store";
            var edits = await ReadEdits(recording, artifacts, ct);
            return Results.Json(new
            {
                canEdit = EditableStates.Contains(recording.State),
                changes = CorrectedText.Rows(raw, corrections.Changes, edits),
                skipped = corrections.Skipped,
                doubts = CorrectedText.DoubtRows(raw, await ReadDoubts(recording, artifacts, ct), edits),
            }, WebJson);
        });

        group.MapPut("/{id:guid}/corrections/{line:int}", (Guid id, int line, EditPut? body, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
            ChangeEdit(id, line, body, context, repository, artifacts));

        group.MapDelete("/{id:guid}/corrections/{line:int}/edit", (Guid id, int line, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
            ChangeEdit(id, line, null, context, repository, artifacts));
    }

    private static async Task<IReadOnlyList<TranscriptDoubt>> ReadDoubts(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        await Exists(recording, artifacts, ct, OutputStep.DraftArtifact, OutputStep.LegacyDraftArtifact)
            ? OutputText.ExtractDoubts(Encoding.UTF8.GetString(await ReadAll(recording, OutputStep.DraftArtifact, artifacts, ct, OutputStep.LegacyDraftArtifact)))
            : [];

    /// <summary>A null body removes every owner change of the line. A line of a Claude change or of a doubt of the current draft can change.</summary>
    private static async Task<IResult> ChangeEdit(Guid id, int line, EditPut? body, HttpContext context, IRecordingRepository repository, IArtifactStore artifacts)
    {
        var ct = context.RequestAborted;
        if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
        if (await ReadJson<CorrectionsFile>(recording, CorrectStep.CorrectionsArtifact, artifacts, ct) is not { } corrections
            || !EditableStates.Contains(recording.State)) return Results.Conflict();
        var isChange = corrections.Changes.Any(c => c.Line == line);
        var heard = (await ReadDoubts(recording, artifacts, ct)).Where(d => d.Lines.Contains(line)).Select(d => d.Heard).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (!isChange && heard.Count == 0) return Results.NotFound();
        var isPut = context.Request.Method == HttpMethods.Put;
        // A revert stands alone. Otherwise the body has new words, checked texts (keep the words) or both.
        // An empty list comes only with new words: they answer no possible error of the line.
        // PutBack says that the new words take Claude's correction back.
        if (isPut && (body is null
            || (body.Revert && (!isChange || body.After is not null || body.Checked is not null))
            || (!body.Revert && body.After is null && body.Checked is null)
            || (body.PutBack && body.After is null)
            || (body.After is { } a && (a.Length == 0 || a.Length > MaxEditChars || a.AsSpan().ContainsAny('\n', '\r')))
            || (body.Checked is { } c && ((c.Count == 0 && body.After is null) || c.Count > MaxChecked || c.Any(t => t is null || t.Length > MaxCheckedChars || !heard.Contains(t))))))
            return Results.BadRequest();

        var raw = Encoding.UTF8.GetString(await ReadAll(recording, TranscribeStep.TranscriptArtifact, artifacts, ct));
        var hash = CorrectedText.RawHash(raw);
        var current = await ReadEdits(recording, artifacts, ct);
        var edits = current?.RawSha256 == hash && current.Edits is not null ? new Dictionary<int, CorrectionEdit>(current.Edits) : [];
        CorrectionEdit? removed = null;
        if (!isPut) edits.Remove(line, out removed);
        else
        {
            var old = edits.GetValueOrDefault(line);
            // An edit with text and no checks already counts for every doubt of the line, so it gets no list.
            IReadOnlyList<string>? checks = old is { After: not null, Checked: null } ? null
                : (old?.Checked ?? []).Concat(body!.Checked?.OfType<string>() ?? []).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
            // Checks of doubts that only an earlier draft named make room first.
            if (checks?.Count > MaxChecked) checks = checks.Where(heard.Contains).ToList();
            if (checks?.Count > MaxChecked) return Results.BadRequest();
            // Null would count new words for every doubt, so a sent empty list stays a list.
            if (checks?.Count == 0 && body!.Checked is null) checks = null;
            // Checked texts alone keep the words: the earlier text or revert of the line stays.
            var before = TextOfLine(raw, [], null, line);
            edits[line] = CorrectedText.Answer(old, body!.After, body.Revert, body.PutBack, body.Checked?.OfType<string>().ToList(),
                checks, before, TextOfLine(raw, corrections.Changes, current, line));
        }
        var file = new EditsFile(hash, edits);

        await WriteJson(recording, CorrectedText.EditsArtifact, file, artifacts, ct);
        // A keep, and the delete of a keep, change no words: the transcripts stay and the output does not become outdated.
        var keepOnly = isPut ? body is { Revert: false, After: null } : removed is { Revert: false, After: null };
        if (keepOnly) return Results.NoContent();
        var corrected = CorrectedText.Build(raw, corrections.Changes, file);
        await WriteText(recording, CorrectStep.CorrectedArtifact, corrected, artifacts, ct);
        if (await ReadJson<Dictionary<string, string?>>(recording, SpeakersStep.MapArtifact, artifacts, ct) is { } map)
            await WriteText(recording, SpeakersStep.NamedArtifact, Speakers.ApplyNames(corrected, new SpeakerMap(map)), artifacts, ct);
        return Results.NoContent();
    }

    private static string TextOfLine(string raw, IReadOnlyList<CorrectionChange> changes, EditsFile? edits, int line) =>
        CorrectedText.Build(raw, changes, edits).Split('\n').ElementAtOrDefault(line - 1)?.TrimEnd('\r') ?? "";

    private static async Task<(string Transcript, IReadOnlyList<string> Labels)?> ReadTranscript(Recording recording, IArtifactStore artifacts, CancellationToken ct)
    {
        foreach (var name in new[] { CorrectStep.CorrectedArtifact, TranscribeStep.TranscriptArtifact })
            if (await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct) is { } stream)
            {
                await using (stream)
                {
                    using var reader = new StreamReader(stream, Encoding.UTF8);
                    var text = await reader.ReadToEndAsync(ct);
                    return (text, Speakers.GuestLabels(text));
                }
            }
        return null;
    }

    private static async Task<T?> ReadJson<T>(Recording recording, string name, IArtifactStore artifacts, CancellationToken ct) where T : class
    {
        await using var stream = await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct);
        if (stream is null) return null;
        try { return await JsonSerializer.DeserializeAsync<T>(stream, WebJson, ct); }
        catch (JsonException) { return null; }
    }

    private static object Page(string transcript, string label, int skip)
    {
        var picked = Speakers.Pick(transcript, label, skip, ExcerptPage + 1);
        return new { excerpts = picked.Take(ExcerptPage), hasMore = picked.Count > ExcerptPage };
    }

    /// <summary>The carousel API. Reads and writes artifacts only: the Claude call happens in the worker.</summary>
    private static void MapSpeakers(RouteGroupBuilder group)
    {
        group.MapGet("/{id:guid}/speakers", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await ReadTranscript(recording, artifacts, ct) is not var (transcript, labels)) return Results.Conflict();
            var proposals = await ReadJson<List<SpeakerProposal>>(recording, SpeakersStep.ProposalArtifact, artifacts, ct) ?? [];
            var saved = await ReadJson<Dictionary<string, string?>>(recording, SpeakersStep.MapArtifact, artifacts, ct) ?? [];
            var ask = await ReadJson<SpeakerAsk>(recording, SpeakersStep.AskArtifact, artifacts, ct);
            context.Response.Headers.CacheControl = "no-store";
            IReadOnlyList<ClipSpan>? spans = null;
            if (await artifacts.OpenRead(recording.Tenant, recording.Id, TranscribeStep.ResponseArtifact, ct) is { } response)
                await using (response)
                {
                    using var reader = new StreamReader(response, Encoding.UTF8);
                    spans = AudioClips.LineSpans(TranscriptFormatter.ParseResponse(await reader.ReadToEndAsync(ct)));
                }
            var parsed = Speakers.Parse(transcript);
            return Results.Json(new
            {
                attendees = recording.Attendees,
                labels = labels.Select(label =>
                {
                    var page = Speakers.Pick(transcript, label, 0, ExcerptPage + 1);
                    var p = proposals.FirstOrDefault(x => x.Label == label);
                    return new
                    {
                        label,
                        proposal = p is null ? null : new { attendee = p.Attendee, reason = p.Reason },
                        saved = SpeakerStart.Effective(saved, recording.Attendees).GetValueOrDefault(label),
                        sample = spans is null || AudioClips.SampleLine(parsed, spans, label) is not { } sl ? null : new { line = sl },
                        excerpts = page.Take(ExcerptPage),
                        hasMore = page.Count > ExcerptPage,
                    };
                }),
                asking = ask?.Label,
            }, WebJson);
        });

        group.MapGet("/{id:guid}/speakers/excerpts", async (Guid id, string? label, int? skip, HttpContext context,
            [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await ReadTranscript(recording, artifacts, ct) is not var (transcript, labels)) return Results.Conflict();
            if (label is null || !labels.Contains(label) || skip is < 0) return Results.BadRequest();
            return Results.Json(Page(transcript, label, skip ?? 0), WebJson);
        });

        group.MapPost("/{id:guid}/speakers/ask", async (Guid id, AskPost post, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, ct) is not { } recording) return Results.NotFound();
            if (await ReadTranscript(recording, artifacts, ct) is not var (_, labels)) return Results.Conflict();
            if (post?.Label is null || !labels.Contains(post.Label) || post.Lines is not { Count: > 0 and <= MaxAskLines }) return Results.BadRequest();
            if (recording.State != RecordingState.AwaitingSpeakers) return Results.Conflict();
            await WriteJson(recording, SpeakersStep.AskArtifact, new SpeakerAsk(post.Label, post.Lines), artifacts, ct);
            if (!await repository.TryMarkQueuedForRetry(tenant, id, ct)) return Results.Conflict();
            UsageMetrics.SpeakersAskAgain.Add(1);
            return Results.Accepted();
        });

        group.MapPost("/{id:guid}/speakers", async (Guid id, SpeakersPost post, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await ReadTranscript(recording, artifacts, ct) is not var (_, labels)) return Results.Conflict();
            if (post?.Names is not { } names || names.Any(n => !labels.Contains(n.Key) || (n.Value is not null && !recording.Attendees.Contains(n.Value)))) return Results.BadRequest();
            return await SaveMap(recording, names, labels, repository, artifacts, ct);
        });

        group.MapPost("/{id:guid}/speakers/skip", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
            await repository.Get(Tenant(context), id, context.RequestAborted) is { } recording
                ? await SaveMap(recording, [], (await ReadTranscript(recording, artifacts, context.RequestAborted))?.Labels ?? [], repository, artifacts, context.RequestAborted, skip: true) : Results.NotFound());

        // The step ran before (a record exists). Its saved map and proposals stay, so the owner edits them.
        group.MapPost("/{id:guid}/speakers/reopen", async (Guid id, bool? replaceEdits, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] IStepStore? steps) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, ct) is not { } recording) return Results.NotFound();
            if (recording.State != RecordingState.Done || steps is null || await steps.Get(tenant, id, PipelineSteps.Speakers, ct) is null) return Results.Conflict();
            if (replaceEdits != true && await HasOwnerVersion(recording, artifacts, ct)) return OutputEdited();
            return await repository.SetState(id, RecordingState.AwaitingSpeakers, null, null, RecordingState.Done, ct) ? Results.Accepted() : Results.Conflict();
        });

        // The step never ran: the same start as a save of new attendees.
        group.MapPost("/{id:guid}/speakers/start", async (Guid id, bool? replaceEdits, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts,
            [FromServices] IStepStore? steps, [FromServices] IStepSettingsStore? settings) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (replaceEdits != true && await HasOwnerVersion(recording, artifacts, ct)) return OutputEdited();
            return await SpeakersCanStart(recording, artifacts, steps, settings, ct) && await QueueSpeakers(recording, repository, artifacts, ct) ? Results.Accepted() : Results.Conflict();
        });

        // For the "Add labels" dialog: how many of the selected recordings are finished with a label without a name. Reads a transcript only for a selected Done recording.
        group.MapPost("/speakers-unknown", async (SpeakersPreviewPost post, HttpContext context, [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts,
            [FromServices] IStepSettingsStore? settings) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            if (post?.Ids is not { Count: <= MaxZipIds } ids) return Results.BadRequest();
            if (!await SpeakersEnabled(settings, tenant, ct)) return Results.Json(new { count = 0 }, WebJson);
            var count = 0;
            foreach (var recording in await repository.List(tenant, ct))
                if (ids.Contains(recording.Id) && recording.State == RecordingState.Done && await ReadTranscript(recording, artifacts, ct) is var (_, labels)
                    && SpeakerStart.Unnamed(labels, await SavedMap(recording, artifacts, ct), recording.Attendees).Count > 0) count++;
            return Results.Json(new { count }, WebJson);
        });
    }

    private static async Task<bool> SpeakersEnabled(IStepSettingsStore? settings, TenantId tenant, CancellationToken ct) =>
        settings is not null && (await settings.Get(tenant, PipelineSteps.Speakers, ct)).Enabled;

    private static async Task<Dictionary<string, string?>> SavedMap(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        await ReadJson<Dictionary<string, string?>>(recording, SpeakersStep.MapArtifact, artifacts, ct) ?? [];

    /// <summary>Queues the Speakers step for a Done recording. The old proposals are for the old attendees, so they go first.</summary>
    private static async Task<bool> QueueSpeakers(Recording recording, IRecordingRepository repository, IArtifactStore artifacts, CancellationToken ct)
    {
        try
        {
            await artifacts.DeletePrefix(recording.Tenant, recording.Id, SpeakersStep.ProposalArtifact, ct);
            return await repository.TryMarkQueuedForRetry(recording.Tenant, recording.Id, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException) { return false; }
    }

    private static async Task<bool> StartSpeakersOnSave(IReadOnlyList<string> before, Recording after, IRecordingRepository repository, IArtifactStore artifacts, IStepSettingsStore? settings, CancellationToken ct)
    {
        try
        {
            // The save never carries a yes to replace the owner's version, so it starts no run.
            if (await HasOwnerVersion(after, artifacts, ct)) return false;
            if (after.Attendees.Count == 0 || !await SpeakersEnabled(settings, after.Tenant, ct) || await ReadTranscript(after, artifacts, ct) is not var (_, labels)) return false;
            return SpeakerStart.OnSave(before, after.Attendees, labels, await SavedMap(after, artifacts, ct)) && await QueueSpeakers(after, repository, artifacts, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException) { return false; }
    }

    /// <summary>True for a Done recording whose Speakers step never ran and that a start would ask about.</summary>
    private static async Task<bool> SpeakersCanStart(Recording recording, IArtifactStore artifacts, IStepStore? steps, IStepSettingsStore? settings, CancellationToken ct) =>
        recording.State == RecordingState.Done && recording.Attendees.Count > 0 && steps is not null
        && await SpeakersEnabled(settings, recording.Tenant, ct)
        && await steps.Get(recording.Tenant, recording.Id, PipelineSteps.Speakers, ct) is null
        && await ReadTranscript(recording, artifacts, ct) is var (_, labels) && SpeakerStart.NeverAsked(recording.Attendees, labels, await SavedMap(recording, artifacts, ct));

    public sealed record SpeakersPreviewPost(List<Guid>? Ids);

    private static void MapClips(RouteGroupBuilder group)
    {
        group.MapPost("/{id:guid}/clips", async (Guid id, ClipPost? post, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] ISideRequestQueue queue) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (post?.Purpose is not { } purpose || post.Line is not { } line || !ClipKeys.TryParse(ClipKeys.Key(purpose, line), out _, out _)) return Results.BadRequest();
            if (!await Exists(recording, artifacts, ct, TranscribeStep.ResponseArtifact) || !await Exists(recording, artifacts, ct, TranscribeStep.AudioArtifact)
                || (purpose == "speakers" && recording.State != RecordingState.AwaitingSpeakers)) return Results.Conflict();
            if (await Exists(recording, artifacts, ct, ClipKeys.Artifact(purpose, line))) return Results.Ok();
            await queue.Enqueue(recording.Tenant, id, ClipKeys.Kind, ClipKeys.Key(purpose, line), ct);
            return Results.Accepted();
        });

        group.MapGet("/{id:guid}/clips/{purpose}/{line:int}", async (Guid id, string purpose, int line, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] ISideRequestQueue queue) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording || !ClipKeys.TryParse(ClipKeys.Key(purpose, line), out _, out _)) return Results.NotFound();
            if (await artifacts.OpenRead(recording.Tenant, id, ClipKeys.Artifact(purpose, line), ct) is { } wav)
            {
                context.Response.Headers.CacheControl = "no-store";
                context.Response.Headers.XContentTypeOptions = "nosniff";
                return Results.File(wav, "audio/wav");
            }
            return await queue.Latest(recording.Tenant, id, ClipKeys.Kind, ClipKeys.Key(purpose, line), ct) switch
            {
                { Status: SideRequestStatus.Pending or SideRequestStatus.Leased } => Results.Accepted(),
                { Status: SideRequestStatus.Failed } f => Results.Json(new { reason = f.Reason }, statusCode: StatusCodes.Status422UnprocessableEntity),
                _ => Results.NotFound(),
            };
        });
    }

    private static async Task<IResult> SaveMap(Recording recording, Dictionary<string, string?> names, IReadOnlyCollection<string> labels, IRecordingRepository repository, IArtifactStore artifacts, CancellationToken ct, bool skip = false)
    {
        if (recording.State != RecordingState.AwaitingSpeakers) return Results.Conflict();
        // A skip, or a save that changes no name, keeps the earlier map: its names stay.
        var earlier = await ReadJson<Dictionary<string, string?>>(recording, SpeakersStep.MapArtifact, artifacts, ct);
        // The earlier names count as stored, also those of an attendee who is gone: "Not an attendee" for such a label is a change.
        var chosen = names.Where(p => !string.IsNullOrWhiteSpace(p.Value));
        var stored = earlier?.Where(p => !string.IsNullOrWhiteSpace(p.Value));
        if (earlier is null || (!skip && !chosen.OrderBy(p => p.Key).SequenceEqual(stored!.OrderBy(p => p.Key))))
            await WriteJson(recording, SpeakersStep.MapArtifact, names, artifacts, ct);
        await artifacts.DeletePrefix(recording.Tenant, recording.Id, ClipKeys.SpeakersPrefix, ct);
        var proposals = await ReadJson<List<SpeakerProposal>>(recording, SpeakersStep.ProposalArtifact, artifacts, ct) ?? [];
        if (!await repository.TryMarkQueuedForRetry(recording.Tenant, recording.Id, ct)) return Results.Conflict();
        // The labels come from the transcript, so a skip counts every label as skipped.
        foreach (var label in labels)
            UsageMetrics.Count(UsageMetrics.SpeakerLabels, "result", !names.TryGetValue(label, out var name) ? "skipped"
                : name is null ? "not_attendee" : proposals.Any(p => p.Label == label && p.Attendee == name) ? "kept" : "changed");
        return Results.Accepted();
    }

    private static Task WriteJson<T>(Recording recording, string name, T value, IArtifactStore artifacts, CancellationToken ct) =>
        artifacts.Write(recording.Tenant, recording.Id, name, new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(value, WebJson)), ct);

    /// <summary>True when the recording is Done and the transcript chain now gives another summary fingerprint than the one the output step stored (a new named transcript).</summary>
    internal static async Task<bool> ChainOutdated(Recording recording, IArtifactStore artifacts, IStepStore? steps, IOutputTypeRepository? types, IStepSettingsStore? settings, CancellationToken ct)
    {
        if (recording.State != RecordingState.Done || steps is null || settings is null || recording.TypeId is not { } typeId || types is null
            || await steps.Get(recording.Tenant, recording.Id, PipelineSteps.Output, ct) is not { } stored
            || await types.Get(recording.Tenant, typeId, ct) is not { } type) return false;
        var ctx = new StepContext(recording, artifacts, ct);
        var (name, bytes) = await TranscriptChain.Latest(ctx, settings);
        var model = (await settings.Get(recording.Tenant, PipelineSteps.Output, ct)).Model;
        return OutputStep.ComputeFingerprint(name, bytes, model, type.Instructions, await OutputStep.PairsKey(ctx, name, bytes, model, type.Instructions)) != stored.Fingerprint;
    }

    /// <summary>True when the recording is Done and its stored Transcribe fingerprint differs from the current one (for example after a locale change).</summary>
    internal static async Task<bool> TranscriptOutdated(Recording recording, IArtifactStore artifacts, IStepStore? steps, CancellationToken ct)
    {
        if (recording.State != RecordingState.Done || steps is null
            || await steps.Get(recording.Tenant, recording.Id, "transcribe", ct) is not { } stored
            || await artifacts.OpenRead(recording.Tenant, recording.Id, TranscribeStep.AudioArtifact, ct) is not { } wav) return false;
        await using (wav) return await TranscribeStep.ComputeFingerprint(wav, recording.Locales, ct) is var current
            && current != stored.Fingerprint && current + StepRecord.AcceptedSuffix != stored.Fingerprint;
    }

    /// <summary>True when the recording is Done and the SHA-256 of its stored type.md differs from that of the current type text. No Claude call.</summary>
    internal static async Task<bool> OutputOutdated(Recording recording, IArtifactStore artifacts, IOutputTypeRepository? types, CancellationToken ct)
    {
        if (recording.State != RecordingState.Done || recording.TypeId is not { } typeId || types is null
            || await types.Get(recording.Tenant, typeId, ct) is not { } type
            || await artifacts.OpenRead(recording.Tenant, recording.Id, OutputStep.TypeArtifact, ct) is not { } stored) return false;
        await using (stored)
        {
            using var buffer = new MemoryStream();
            await stored.CopyToAsync(buffer, ct);
            return OutputStep.TypeHash(buffer.ToArray()) != OutputStep.TypeHash(Encoding.UTF8.GetBytes(type.Instructions));
        }
    }

    private static Task<ShownOutput?> ReadOutput(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        CurrentOutput.Read(artifacts, recording.Tenant, recording.Id, ct);

    private static async Task<bool> HasOwnerVersion(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        await ReadOutput(recording, artifacts, ct) is { Edited: true };

    private static IResult OutputEdited() => Results.Conflict(new { reason = OutputEditedReason });

    /// <summary>Hash of the current output for the web page, or null when there is none.</summary>
    private static async Task<string?> HtmlSourceHash(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        await ReadOutput(recording, artifacts, ct) is { } shown ? HtmlOutput.SourceHash(shown.Utf8) : null;

    private static async Task<string?> StoredSource(Recording recording, IArtifactStore artifacts, CancellationToken ct)
    {
        if (!await Exists(recording, artifacts, ct, HtmlOutput.Artifact)) return null;
        try { return Encoding.UTF8.GetString(await ReadAll(recording, HtmlOutput.SourceArtifact, artifacts, ct)).Trim(); }
        catch (FileNotFoundException) { return null; }
    }

    internal static async Task<(string Status, string? Reason)> OutputHtmlStatus(Recording r, IArtifactStore a, ISideRequestQueue? q, CancellationToken ct)
    {
        var hash = await HtmlSourceHash(r, a, ct);
        var stored = await StoredSource(r, a, ct);
        if (hash is not null && stored == hash) return ("ready", null);
        var latest = hash is null || q is null ? null : await q.Latest(r.Tenant, r.Id, HtmlOutput.Kind, hash, ct);
        return latest?.Status switch
        {
            SideRequestStatus.Pending or SideRequestStatus.Leased => ("pending", null),
            SideRequestStatus.Failed => ("failed", latest.Reason),
            _ => await Exists(r, a, ct, HtmlOutput.Artifact) ? ("outdated", null) : ("none", null),
        };
    }

    private static JsonSerializerOptions JsonOptionsOf(HttpContext context) =>
        context.RequestServices.GetRequiredService<IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>>().Value.SerializerOptions;

    /// <summary>Adds "parts" to a joined recording and "joinedInto" to a part. Any other recording gets neither.</summary>
    private static async Task AddJoinRelation(JsonObject node, HttpContext context, Recording recording)
    {
        if (context.RequestServices.GetService<IRecordingJoins>() is not { } joins) return;
        var ct = context.RequestAborted;
        var repository = context.RequestServices.GetRequiredService<IRecordingRepository>();
        var json = JsonOptionsOf(context);
        var parts = new JsonArray();
        foreach (var partId in await joins.PartsOf(recording.Tenant, recording.Id, ct))
            if (await repository.Get(recording.Tenant, partId, ct) is { } p)
                parts.Add(JsonSerializer.SerializeToNode(new { p.Id, p.Title, p.RecordedAt, p.State }, json));
        if (parts.Count > 0) node["parts"] = parts;
        if (await joins.JoinedOf(recording.Tenant, recording.Id, ct) is { } joinedId && await repository.Get(recording.Tenant, joinedId, ct) is { } joined)
            node["joinedInto"] = JsonSerializer.SerializeToNode(new { joined.Id, joined.Title }, json);
    }

    private static async Task<IResult> View(HttpContext context, Recording recording, IArtifactStore artifacts, IStepStore? steps, IOutputTypeRepository? types, IStepSettingsStore? settings)
    {
        var node = JsonSerializer.SerializeToNode(recording, JsonOptionsOf(context))!.AsObject();
        await AddJoinRelation(node, context, recording);
        node["transcriptOutdated"] = await TranscriptOutdated(recording, artifacts, steps, context.RequestAborted);
        var type = recording.TypeId is { } typeId && types is not null ? await types.Get(recording.Tenant, typeId, context.RequestAborted) : null;
        node["typeName"] = type?.Name;
        node["writingLine"] = type?.StatusLine is { Length: > 0 } s ? s : $"Writing {type?.Name ?? "output"}";
        node["typeDeleted"] = recording.TypeId is not null && type is null;
        node["outputOutdated"] = await OutputOutdated(recording, artifacts, types, context.RequestAborted)
            || await ChainOutdated(recording, artifacts, steps, types, settings, context.RequestAborted);
        (node["outputHtml"], node["outputHtmlReason"]) = await OutputHtmlStatus(recording, artifacts, context.RequestServices.GetService<ISideRequestQueue>(), context.RequestAborted);
        node["namedTranscript"] = await Exists(recording, artifacts, context.RequestAborted, SpeakersStep.NamedArtifact);
        node["speakersDone"] = recording.State == RecordingState.Done && steps is not null
            && await steps.Get(recording.Tenant, recording.Id, PipelineSteps.Speakers, context.RequestAborted) is not null;
        node["speakersCanStart"] = await SpeakersCanStart(recording, artifacts, steps, settings, context.RequestAborted);
        var shown = await ReadOutput(recording, artifacts, context.RequestAborted);
        node["outputEdited"] = shown?.Edited ?? false;
        node["outputVersion"] = shown?.Version;
        if (TatlOneDrive.Available(context.RequestServices))
            node["inbox"] = JsonSerializer.SerializeToNode(await TatlOneDrive.InboxView(context, recording, type?.Name), JsonOptionsOf(context));
        node["artifacts"] = new JsonObject
        {
            ["raw"] = await Exists(recording, artifacts, context.RequestAborted, TranscribeStep.TranscriptArtifact),
            ["corrected"] = await Exists(recording, artifacts, context.RequestAborted, CorrectStep.CorrectedArtifact),
            ["output"] = shown is not null,
        };
        return Results.Json(node, statusCode: 200);
    }

    private const int MaxZipIds = 100;

    private static async Task<string?> TypeName(Recording recording, IOutputTypeRepository? types, CancellationToken ct) =>
        recording.TypeId is { } typeId && types is not null ? (await types.Get(recording.Tenant, typeId, ct))?.Name : null;

    private static async Task<byte[]> ReadAll(Recording recording, string name, IArtifactStore artifacts, CancellationToken ct, string? fallback = null)
    {
        await using var stream = await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct)
            ?? (fallback is null ? null : await artifacts.OpenRead(recording.Tenant, recording.Id, fallback, ct)) ?? throw new FileNotFoundException(name);
        using var buffer = new MemoryStream();
        await stream.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }

    private static async Task<byte[]?> ReadOptional(Recording recording, string name, IArtifactStore artifacts, CancellationToken ct)
    {
        try { return await ReadAll(recording, name, artifacts, ct); }
        catch (FileNotFoundException) { return null; }
    }

    private static async Task<byte[]> ReadLatestTranscript(Recording recording, IArtifactStore artifacts, CancellationToken ct)
    {
        foreach (var name in TranscriptChain.Order)
            if (await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct) is not null) return await ReadAll(recording, name, artifacts, ct);
        throw new FileNotFoundException(TranscribeStep.TranscriptArtifact);
    }

    private static async Task<(IReadOnlyList<QuestionItem> Questions, string Transcript)> ReadQuestions(Recording recording, IArtifactStore artifacts, CancellationToken ct) =>
        (OutputText.ExtractQuestionItems(Encoding.UTF8.GetString(await ReadAll(recording, OutputStep.DraftArtifact, artifacts, ct, OutputStep.LegacyDraftArtifact))),
            Encoding.UTF8.GetString(await ReadLatestTranscript(recording, artifacts, ct)));

    /// <summary>The CLI's add_transcript_context format: the question, then one "Transcript context:" block per run of lines.</summary>
    private static string WithContext(string question, string transcript)
    {
        var blocks = new List<List<ContextLine>>();
        foreach (var line in OutputText.QuestionContext(question, transcript))
            if (blocks.Count > 0 && blocks[^1][^1].Line + 1 == line.Line) blocks[^1].Add(line);
            else blocks.Add([line]);
        return question + string.Concat(blocks.Select(b =>
            "\n     Transcript context:\n" + string.Join("\n", b.Select(c => $"       L{c.Line:D4}: {c.Text}"))));
    }

    private static async Task<bool> Exists(Recording recording, IArtifactStore artifacts, CancellationToken ct, params string[] names)
    {
        foreach (var name in names)
        {
            await using var stream = await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct);
            if (stream is not null) return true;
        }
        return false;
    }

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());
}
