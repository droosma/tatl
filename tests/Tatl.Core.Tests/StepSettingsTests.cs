using Tatl.Core;

namespace Tatl.Core.Tests;

/// <summary>The in-memory store other tests use. It follows the same rules as the Postgres store.</summary>
public sealed class InMemoryStepSettingsStore : IStepSettingsStore
{
    private readonly Dictionary<(TenantId, string), StepSetting> rows = [];

    public Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct) =>
        Task.FromResult<IReadOnlyList<StepSetting>>([.. PipelineStepCatalog.Defaults.Select(d => rows.GetValueOrDefault((tenant, d.Step), d))]);

    public async Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct) =>
        (await List(tenant, ct)).FirstOrDefault(s => s.Step == step) ?? throw new ArgumentException($"Unknown step '{step}'.", nameof(step));

    public Task Save(TenantId tenant, StepSetting setting, CancellationToken ct)
    {
        PipelineStepCatalog.Validate(setting);
        rows[(tenant, setting.Step)] = setting;
        return Task.CompletedTask;
    }
}

public class StepSettingsTests
{
    private static readonly TenantId One = TenantId.Parse("github:1");

    [Fact]
    public async Task List_returns_defaults_save_is_per_tenant_and_bad_input_is_rejected()
    {
        IStepSettingsStore store = new InMemoryStepSettingsStore();
        Assert.Equal(PipelineStepCatalog.Defaults, await store.List(One, default));

        await store.Save(One, new StepSetting("correct", false, "sonnet"), default);
        Assert.Equal(new StepSetting("correct", false, "sonnet"), await store.Get(One, "correct", default));
        Assert.Equal(PipelineStepCatalog.Defaults, await store.List(TenantId.Parse("github:2"), default));

        await Assert.ThrowsAsync<ArgumentException>(() => store.Save(One, new StepSetting("correct", true, "--x"), default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.Save(One, new StepSetting("output", false, "sonnet"), default));
        await Assert.ThrowsAsync<ArgumentException>(() => store.Save(One, new StepSetting("nope", true, "haiku"), default));
    }
}
