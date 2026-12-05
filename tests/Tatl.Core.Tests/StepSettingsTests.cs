using Tatl.Core;

namespace Tatl.Core.Tests;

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
