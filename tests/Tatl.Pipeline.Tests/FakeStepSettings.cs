using Tatl.Core;

namespace Tatl.Pipeline.Tests;

/// <summary>Catalog defaults, with overrides set by a test.</summary>
internal sealed class FakeStepSettings : IStepSettingsStore
{
    private readonly Dictionary<string, StepSetting> rows = PipelineStepCatalog.Defaults.ToDictionary(d => d.Step);

    public FakeStepSettings Set(string step, bool enabled, string model)
    {
        rows[step] = new StepSetting(step, enabled, model);
        return this;
    }

    public Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct) => Task.FromResult<IReadOnlyList<StepSetting>>([.. rows.Values]);
    public Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct) => Task.FromResult(rows[step]);
    public Task Save(TenantId tenant, StepSetting setting, CancellationToken ct) { rows[setting.Step] = setting; return Task.CompletedTask; }
}
