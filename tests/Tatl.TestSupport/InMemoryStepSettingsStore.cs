using System.Collections.Concurrent;
using Tatl.Core;

namespace Tatl.TestSupport;

/// <summary>The in-memory store all test projects use. <see cref="Save"/> follows the same rules as the Postgres store.</summary>
public sealed class InMemoryStepSettingsStore : IStepSettingsStore
{
    private readonly ConcurrentDictionary<(TenantId, string), StepSetting> rows = new();
    private readonly ConcurrentDictionary<string, StepSetting> overrides = new();

    /// <summary>Sets a row for every tenant, with no validation. Tests use it to reach states the API refuses.</summary>
    public InMemoryStepSettingsStore Set(string step, bool enabled, string model)
    {
        overrides[step] = new StepSetting(step, enabled, model);
        return this;
    }

    public Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<StepSetting>>([.. PipelineStepCatalog.Defaults.Select(d =>
            rows.TryGetValue((tenant, d.Step), out var saved) ? saved : overrides.GetValueOrDefault(d.Step, d))]);

    public async Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct) =>
        (await List(tenant, ct)).FirstOrDefault(s => s.Step == step) ?? throw new ArgumentException($"Unknown step '{step}'.", nameof(step));

    public Task Save(TenantId tenant, StepSetting setting, CancellationToken ct)
    {
        PipelineStepCatalog.Validate(setting);
        rows[(tenant, setting.Step)] = setting;
        return Task.CompletedTask;
    }
}
