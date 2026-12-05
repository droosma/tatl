using Microsoft.AspNetCore.Mvc;
using Tatl.Adapters.Postgres;
using Tatl.Core;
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

    private const string MeetingStatusLine = "Summarizing";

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
                types = [await repository.EnsureSeeded(tenant, "Meeting", SummaryPrompts.MeetingType, context.RequestAborted, MeetingStatusLine)];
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

        group.MapDelete("/{id:guid}", async (Guid id, HttpContext context, [FromServices] IOutputTypeRepository repository) =>
            await repository.Delete(Tenant(context), id, context.RequestAborted) switch
            {
                { Outcome: DeleteOutcome.Deleted } => Results.NoContent(),
                { Outcome: DeleteOutcome.InUse } r => Results.Json(new { error = "in-use", recordings = r.Recordings }, statusCode: StatusCodes.Status409Conflict),
                _ => Results.NotFound(),
            });
    }
}
