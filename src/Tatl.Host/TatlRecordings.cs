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
            builder.Services.AddScoped<IJobQueue, PostgresJobQueue>();
            builder.Services.AddScoped<IStepStore, PostgresStepStore>();
            builder.Services.AddScoped<IRecordingEvents, QueueingRecordingEvents>();
        }
    }

    private static readonly Dictionary<string, string> Served = new()
    {
        [TranscribeStep.TranscriptArtifact] = "text/plain; charset=utf-8",
        [CorrectStep.CorrectedArtifact] = "text/plain; charset=utf-8",
        [CorrectStep.CorrectionsArtifact] = "application/json",
    };

    public static void MapTatlRecordings(this WebApplication app)
    {
        var group = app.MapGroup("/api/recordings").RequireAuthorization(TatlAuth.AllowedPolicy);

        group.MapGet("", async (HttpContext context, [FromServices] IRecordingRepository repository) =>
            (await repository.List(Tenant(context), context.RequestAborted))
                .OrderByDescending(r => r.RecordedAt ?? r.UploadedAt).ThenByDescending(r => r.UploadedAt));

        group.MapGet("/{id:guid}", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository,
            [FromServices] IArtifactStore artifacts, [FromServices] IStepStore? steps) =>
            await repository.Get(Tenant(context), id, context.RequestAborted) is { } recording
                ? await View(context, recording, artifacts, steps) : Results.NotFound());

        // Only the names in Served are downloadable. Any other name is 404, so no file name reaches the store from the URL.
        group.MapGet("/{id:guid}/artifacts/{name}", async (Guid id, string name, HttpContext context,
            [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (!Served.TryGetValue(name, out var contentType) || await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await artifacts.OpenRead(recording.Tenant, id, name, ct) is not { } stream) return Results.NotFound();
            context.Response.Headers.XContentTypeOptions = "nosniff";
            return Results.File(stream, contentType, $"{recording.Title} {name}");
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
            [FromServices] IArtifactStore artifacts, [FromServices] IStepStore? steps) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is null) return Results.NotFound();
            var errors = RecordingValidator.Validate(patch);
            if (errors.Count > 0)
                return Results.ValidationProblem(errors.GroupBy(e => e[..e.IndexOf(':')])
                    .ToDictionary(g => g.Key, g => g.Select(e => e[(e.IndexOf(':') + 2)..]).ToArray()));

            var tenant = Tenant(context);
            if (patch.Locales is { } l) patch = patch with { Locales = RecordingValidator.NormalizeLocales(l) };
            if (!await repository.UpdateMetadata(tenant, id, patch, ct)) return Results.NotFound();
            return await repository.Get(tenant, id, ct) is { } updated ? await View(context, updated, artifacts, steps) : Results.NotFound();
        });

        // Retry from Failed, from Done with an outdated transcript, or from a running state with no live job. A recording of another tenant is a 404.
        group.MapPost("/{id:guid}/retry", async (Guid id, HttpContext context,
            [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts,
            [FromServices] IStepStore? steps) =>
        {
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, context.RequestAborted) is not { } recording) return Results.NotFound();
            // A Done recording runs again only when its transcript no longer matches its inputs (the locales changed).
            if (recording.State == RecordingState.Done && !await TranscriptOutdated(recording, artifacts, steps, context.RequestAborted))
                return Results.Conflict();
            return await repository.TryMarkQueuedForRetry(tenant, id, context.RequestAborted) ? Results.Accepted() : Results.Conflict();
        });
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

    private static async Task<IResult> View(HttpContext context, Recording recording, IArtifactStore artifacts, IStepStore? steps)
    {
        var node = JsonSerializer.SerializeToNode(recording, context.RequestServices.GetRequiredService<IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>>().Value.SerializerOptions)!.AsObject();
        node["transcriptOutdated"] = await TranscriptOutdated(recording, artifacts, steps, context.RequestAborted);
        node["artifacts"] = new JsonObject
        {
            ["raw"] = await Exists(recording, TranscribeStep.TranscriptArtifact, artifacts, context.RequestAborted),
            ["corrected"] = await Exists(recording, CorrectStep.CorrectedArtifact, artifacts, context.RequestAborted),
        };
        return Results.Json(node, statusCode: 200);
    }

    private static async Task<bool> Exists(Recording recording, string name, IArtifactStore artifacts, CancellationToken ct)
    {
        await using var stream = await artifacts.OpenRead(recording.Tenant, recording.Id, name, ct);
        return stream is not null;
    }

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());
}
