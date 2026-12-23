using Microsoft.AspNetCore.Mvc;
using Tatl.Core;
using Tatl.Core.Pipeline;

namespace Tatl.Host;

public sealed record StepSettingPut(bool Enabled, string Model);

/// <summary>Per-step settings per tenant. The tenant comes from the login, never from the request.</summary>
public static class TatlSettings
{
    private static string Label(string step) => step switch
    {
        PipelineSteps.Correct => "Fix obvious mistakes",
        PipelineSteps.Speakers => "Name the attendees",
        _ => "Write the output",
    };

    /// <summary>The <c>test</c> field of the connection GET calls. Null when no test of the stored values exists.</summary>
    public static object? TestView(ConnectionTest? test) =>
        test is null ? null : new { status = test.Status.ToString().ToLowerInvariant(), reason = test.Reason, finishedAt = test.FinishedAt };

    public static void MapTatlSettings(this WebApplication app)
    {
        var group = app.MapGroup("/api/settings/steps").RequireAuthorization(TatlAuth.AllowedPolicy);

        group.MapGet("", async (HttpContext context, [FromServices] IStepSettingsStore store) =>
            Results.Ok((await store.List(TenantId.Of(context.Caller()), context.RequestAborted)).Select(s => new
            {
                step = s.Step,
                label = Label(s.Step),
                enabled = s.Enabled,
                model = s.Model,
                canSwitchOff = PipelineStepCatalog.CanSwitchOff(s.Step),
            })));

        group.MapPut("{step}", async (string step, StepSettingPut body, HttpContext context, [FromServices] IStepSettingsStore store) =>
        {
            if (PipelineStepCatalog.Defaults.All(d => d.Step != step))
                return Results.NotFound();

            var errors = new List<string>();
            if (!ClaudeSettings.IsValidModel(body.Model))
                errors.Add("model: use a lowercase model name such as haiku.");
            if (!body.Enabled && !PipelineStepCatalog.CanSwitchOff(step))
                errors.Add("enabled: this step cannot be switched off.");
            if (errors.Count > 0)
                return Results.BadRequest(new { errors });

            await store.Save(TenantId.Of(context.Caller()), new StepSetting(step, body.Enabled, body.Model), context.RequestAborted);
            return Results.NoContent();
        });
    }
}
