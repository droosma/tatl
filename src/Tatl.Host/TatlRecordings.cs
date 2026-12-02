using Microsoft.AspNetCore.Mvc;
using Tatl.Core;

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
                RecordedAt = patch.RecordedAt ?? recording.RecordedAt,
                Title = patch.Title ?? recording.Title,
                Attendees = patch.Attendees ?? recording.Attendees,
                Tags = patch.Tags ?? recording.Tags,
                Locales = patch.Locales ?? recording.Locales,
            };
            await repository.Update(updated, ct);
            return Results.Ok(updated);
        });
    }

    private static TenantId Tenant(HttpContext context) => TenantId.Of(context.Caller());
}
