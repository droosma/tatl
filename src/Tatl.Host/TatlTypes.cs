using System.Text;
using Microsoft.AspNetCore.Mvc;
using Tatl.Adapters.Postgres;
using Tatl.Core;
using Tatl.Core.Pipeline;
using Tatl.Pipeline;

namespace Tatl.Host;

/// <summary>Output types per tenant. The tenant comes from the login, never from the request.</summary>
public static class TatlTypes
{
    public sealed record TypeBody(string? Name, string? Instructions, string? StatusLine);

    public static void AddTatlTypes(this WebApplicationBuilder builder)
    {
        if (builder.Configuration.GetConnectionString("Tatl") is { Length: > 0 })
            builder.Services.AddScoped<IOutputTypeRepository, PostgresOutputTypeRepository>();
    }

    internal static readonly TypeSeed Seed = new("Meeting", OutputPrompts.MeetingType, "Summarizing");

    private static string? StatusOf(TypeBody b) => b.StatusLine?.Trim() is { Length: > 0 } s ? s : null;

    private static object View(OutputType t) => new { id = t.Id, name = t.Name, instructions = t.Instructions, statusLine = t.StatusLine, updatedAt = t.UpdatedAt };

    private static IResult Invalid(IEnumerable<string> errors) =>
        Results.ValidationProblem(errors.GroupBy(e => e[..e.IndexOf(':')])
            .ToDictionary(g => g.Key, g => g.Select(e => e[(e.IndexOf(':') + 2)..]).ToArray()));

    private static IResult Duplicate() => Invalid(["name: a type with this name exists."]);

    public static void MapTatlTypes(this WebApplication app)
    {
        var group = app.MapGroup("/api/types").RequireAuthorization(TatlAuth.AllowedPolicy);
        static TenantId Tenant(HttpContext c) => TenantId.Of(c.Caller());

        group.MapGet("", async (HttpContext context, [FromServices] IOutputTypeRepository repository) =>
        {
            var tenant = Tenant(context);
            var types = await repository.List(tenant, context.RequestAborted);
            if (types.Count == 0)
                types = [await repository.EnsureSeeded(tenant, Seed.Name, Seed.Instructions, context.RequestAborted, Seed.StatusLine)];
            return Results.Ok(types.Select(View));
        });

        group.MapPost("", async (TypeBody body, HttpContext context, [FromServices] IOutputTypeRepository repository) =>
        {
            if (OutputTypeValidator.Validate(body.Name, body.Instructions, body.StatusLine) is { Count: > 0 } errors) return Invalid(errors);
            try
            {
                var added = await repository.Add(Tenant(context), body.Name!.Trim(), body.Instructions!, context.RequestAborted, StatusOf(body));
                return Results.Created($"/api/types/{added.Id}", View(added));
            }
            catch (DuplicateNameException) { return Duplicate(); }
        });

        group.MapPut("/{id:guid}", async (Guid id, TypeBody body, HttpContext context, [FromServices] IOutputTypeRepository repository) =>
        {
            var ct = context.RequestAborted;
            if (await repository.Get(Tenant(context), id, ct) is null) return Results.NotFound();
            if (OutputTypeValidator.Validate(body.Name, body.Instructions, body.StatusLine) is { Count: > 0 } errors) return Invalid(errors);
            try
            {
                return await repository.Update(Tenant(context), id, body.Name!.Trim(), body.Instructions!, ct, StatusOf(body)) is { } updated
                    ? Results.Ok(View(updated)) : Results.NotFound();
            }
            catch (DuplicateNameException) { return Duplicate(); }
        });

        group.MapPost("/{id:guid}/copy", async (Guid id, HttpContext context, [FromServices] IOutputTypeRepository repository) =>
        {
            var ct = context.RequestAborted;
            var tenant = Tenant(context);
            if (await repository.Get(tenant, id, ct) is not { } source) return Results.NotFound();
            // A concurrent copy can take a name between the check and the insert: the unique index says so, and the next number is tried.
            for (var n = 1; ; n++)
            {
                var suffix = n == 1 ? " (copy)" : $" (copy {n})";
                var name = source.Name[..Math.Min(source.Name.Length, OutputTypeValidator.MaxName - suffix.Length)] + suffix;
                try
                {
                    var copy = await repository.Add(tenant, name, source.Instructions, ct, source.StatusLine);
                    return Results.Created($"/api/types/{copy.Id}", View(copy));
                }
                catch (DuplicateNameException) { }
            }
        });

        MapTry(group);

        group.MapDelete("/{id:guid}", async (Guid id, HttpContext context, [FromServices] IOutputTypeRepository repository) =>
            await repository.Delete(Tenant(context), id, context.RequestAborted) switch
            {
                { Outcome: DeleteOutcome.Deleted } => Results.NoContent(),
                { Outcome: DeleteOutcome.InUse } r => Results.Json(new { error = "in-use", recordings = r.Recordings }, statusCode: StatusCodes.Status409Conflict),
                _ => Results.NotFound(),
            });
    }

    public sealed record TryBody(Guid? RecordingId, string? Instructions);

    // shortcut: the owner's trial is found by a scan of the tenant's recordings for trial.key, and not by a table, so no migration. Upgrade when a tenant has thousands of recordings.
    private static async Task<Recording?> FindTrial(IRecordingRepository recordings, IArtifactStore artifacts, TenantId tenant, CancellationToken ct)
    {
        foreach (var r in await recordings.List(tenant, ct))
        {
            await using var key = await artifacts.OpenRead(tenant, r.Id, TypeTry.KeyArtifact, ct);
            if (key is not null) return r;
        }
        return null;
    }

    /// <summary>A trial of type text on a finished recording. The recording is never changed: the trial has its own side request and artifacts.</summary>
    private static void MapTry(RouteGroupBuilder group)
    {
        group.MapPost("/try", async (TryBody body, HttpContext context, [FromServices] IRecordingRepository recordings, [FromServices] IArtifactStore artifacts,
            [FromServices] ISideRequestQueue queue, [FromServices] IClaudeConnectionStore tokens) =>
        {
            var ct = context.RequestAborted;
            var tenant = TenantId.Of(context.Caller());
            if (body.Instructions?.Length is not (> 0 and <= OutputTypeValidator.MaxInstructions))
                return Invalid([$"instructions: must be 1 to {OutputTypeValidator.MaxInstructions} characters."]);
            Recording? recording;
            if (body.RecordingId is { } id)
            {
                recording = await recordings.Get(tenant, id, ct);
                if (recording is null) return Results.NotFound();
            }
            else recording = (await recordings.List(tenant, ct)).Where(r => r.State == RecordingState.Done).OrderByDescending(r => r.UploadedAt).FirstOrDefault();
            if (recording is not { State: RecordingState.Done } || await tokens.Get(tenant, ct) is null) return Results.Conflict();

            // One trial per owner: the old one goes, wherever it is.
            if (await FindTrial(recordings, artifacts, tenant, ct) is { } old) await artifacts.DeletePrefix(tenant, old.Id, TypeTry.Prefix, ct);
            var key = Guid.NewGuid().ToString("N");
            await artifacts.Write(tenant, recording.Id, TypeTry.InstructionsArtifact, new MemoryStream(Encoding.UTF8.GetBytes(body.Instructions)), ct);
            await artifacts.Write(tenant, recording.Id, TypeTry.KeyArtifact, new MemoryStream(Encoding.ASCII.GetBytes(key)), ct);
            await queue.Enqueue(tenant, recording.Id, TypeTry.Kind, key, ct);
            return Results.Json(new { recordingId = recording.Id, title = recording.Title, trial = true }, statusCode: StatusCodes.Status202Accepted);
        });

        group.MapGet("/try", async (HttpContext context, [FromServices] IRecordingRepository recordings, [FromServices] IArtifactStore artifacts, [FromServices] ISideRequestQueue queue) =>
        {
            var ct = context.RequestAborted;
            var tenant = TenantId.Of(context.Caller());
            if (await FindTrial(recordings, artifacts, tenant, ct) is not { } recording) return Results.NotFound();
            await using var keyStream = await artifacts.OpenRead(tenant, recording.Id, TypeTry.KeyArtifact, ct);
            if (keyStream is null) return Results.NotFound();
            var key = await new StreamReader(keyStream).ReadToEndAsync(ct);
            context.Response.Headers.CacheControl = "no-store";
            if (await queue.Latest(tenant, recording.Id, TypeTry.Kind, key, ct) is not { } state) return Results.NotFound();
            if (state.Status == SideRequestStatus.Failed) return Results.Ok(new { state = "failed", title = recording.Title, reason = state.Reason, trial = true });
            if (state.Status != SideRequestStatus.Done) return Results.Ok(new { state = "working", title = recording.Title, trial = true });
            await using var output = await artifacts.OpenRead(tenant, recording.Id, TypeTry.OutputArtifact, ct);
            if (output is null) return Results.Ok(new { state = "failed", title = recording.Title, reason = "internal", trial = true });
            return Results.Ok(new { state = "ready", title = recording.Title, html = OutputMarkdown.Render(await new StreamReader(output).ReadToEndAsync(ct)), trial = true });
        });
    }
}
