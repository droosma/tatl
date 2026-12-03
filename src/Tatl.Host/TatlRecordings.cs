using Microsoft.AspNetCore.Mvc;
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

        group.MapGet("/{id:guid}", async (Guid id, HttpContext context, [FromServices] IRecordingRepository repository) =>
            await repository.Get(Tenant(context), id, context.RequestAborted) is { } recording ? Results.Ok(recording) : Results.NotFound());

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
            // shortcut: a Retry between the check and the update can race with this; the worker then overwrites the state. Add a conditional update if it matters.
            return await TranscriptAcceptance.Accept(recording, artifacts, steps, repository, ct) ? Results.Ok(recording with { State = RecordingState.Done, FailureReason = null, FailureDetail = null }) : Results.Conflict();
        });

        group.MapPatch("/{id:guid}", async (Guid id, RecordingPatch patch, HttpContext context, [FromServices] IRecordingRepository repository) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is not { } recording) return Results.NotFound();
            var errors = RecordingValidator.Validate(patch);
            if (errors.Count > 0)
                return Results.ValidationProblem(errors.GroupBy(e => e[..e.IndexOf(':')])
                    .ToDictionary(g => g.Key, g => g.Select(e => e[(e.IndexOf(':') + 2)..]).ToArray()));

            var updated = recording with
            {
                RecordedAt = patch.ClearRecordedAt ? null : patch.RecordedAt ?? recording.RecordedAt,
                Title = patch.Title ?? recording.Title,
                Attendees = patch.Attendees ?? recording.Attendees,
                Tags = patch.Tags ?? recording.Tags,
                Locales = patch.Locales is { } l ? RecordingValidator.NormalizeLocales(l) : recording.Locales,
            };
            await repository.Update(updated, ct);
            return Results.Ok(updated);
        });
    }

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());
}
