using Tatl.Core.Pipeline;

namespace Tatl.Core;

public sealed record StepSetting(string Step, bool Enabled, string Model);

public static class PipelineStepCatalog
{
    public static readonly IReadOnlyList<StepSetting> Defaults =
    [
        new(PipelineSteps.Correct, true, "haiku"),
        new(PipelineSteps.Speakers, true, "haiku"),
        new(PipelineSteps.Output, true, "sonnet"),
    ];

    public static bool CanSwitchOff(string step) => step != PipelineSteps.Output;

    /// <summary>The rules every store applies. Throws ArgumentException for an unknown step, an invalid model, or switching off a step that cannot be.</summary>
    public static void Validate(StepSetting setting)
    {
        if (Defaults.All(d => d.Step != setting.Step))
        {
            throw new ArgumentException($"Unknown step '{setting.Step}'.", nameof(setting));
        }

        if (!ClaudeSettings.IsValidModel(setting.Model))
        {
            throw new ArgumentException("The model is not valid.", nameof(setting));
        }

        if (!setting.Enabled && !CanSwitchOff(setting.Step))
        {
            throw new ArgumentException($"Step '{setting.Step}' cannot be switched off.", nameof(setting));
        }
    }
}

public interface IStepSettingsStore
{
    /// <summary>Every catalog step, a stored row or its default.</summary>
    Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct);

    Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct);

    /// <summary>Throws ArgumentException for an unknown step, an invalid model, or switching off a step that cannot be.</summary>
    Task Save(TenantId tenant, StepSetting setting, CancellationToken ct);
}
