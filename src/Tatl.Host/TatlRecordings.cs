using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Host;

/// <summary>Recording list, detail and metadata edit. The tenant comes from the login, never from the request.</summary>
public static class TatlRecordings
{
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

        // Slice 1 serves one artifact. Any other name is 404, so no file name reaches the store from the URL.
        group.MapGet("/{id:guid}/artifacts/{name}", async (Guid id, string name, HttpContext context,
            [FromServices] IRecordingRepository repository, [FromServices] IArtifactStore artifacts) =>
        {
            var ct = context.RequestAborted;
            if (name != "transcript.raw.txt" || await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            if (await artifacts.OpenRead(recording.Tenant, id, name, ct) is not { } stream) return Results.NotFound();
            context.Response.Headers.XContentTypeOptions = "nosniff";
            return Results.File(stream, "text/plain; charset=utf-8", $"{recording.Title} {name}");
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
    }

    /// <summary>True when the recording is Done and its stored Transcribe fingerprint differs from the current one (for example after a locale change).</summary>
    internal static async Task<bool> TranscriptOutdated(Recording recording, IArtifactStore artifacts, IStepStore? steps, CancellationToken ct)
    {
        if (recording.State != RecordingState.Done || steps is null
            || await steps.Get(recording.Id, "transcribe", ct) is not { } stored
            || await artifacts.OpenRead(recording.Tenant, recording.Id, TranscribeStep.AudioArtifact, ct) is not { } wav) return false;
        await using (wav) return await TranscribeStep.ComputeFingerprint(wav, recording.Locales, ct) is var current
            && current != stored.Fingerprint && current + StepRecord.AcceptedSuffix != stored.Fingerprint;
    }

    private static async Task<IResult> View(HttpContext context, Recording recording, IArtifactStore artifacts, IStepStore? steps)
    {
        var node = JsonSerializer.SerializeToNode(recording, context.RequestServices.GetRequiredService<IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>>().Value.SerializerOptions)!.AsObject();
        node["transcriptOutdated"] = await TranscriptOutdated(recording, artifacts, steps, context.RequestAborted);
        return Results.Json(node, statusCode: 200);
    }

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());
}
