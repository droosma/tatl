using Microsoft.EntityFrameworkCore;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

public sealed class StepSettingRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string Step { get; set; } = "";
    public bool Enabled { get; set; }
    public string Model { get; set; } = "";
}

public sealed class PostgresStepSettingsStore(TatlDbContext db) : IStepSettingsStore
{
    public async Task<IReadOnlyList<StepSetting>> List(TenantId tenant, CancellationToken ct)
    {
        var rows = await db.StepSettings.AsNoTracking()
            .Where(r => r.Provider == tenant.Provider && r.UserId == tenant.UserId)
            .ToDictionaryAsync(r => r.Step, ct);
        return [.. PipelineStepCatalog.Defaults.Select(d => rows.TryGetValue(d.Step, out var r) ? new StepSetting(r.Step, r.Enabled, r.Model) : d)];
    }

    public async Task<StepSetting> Get(TenantId tenant, string step, CancellationToken ct) =>
        (await List(tenant, ct)).FirstOrDefault(s => s.Step == step) ?? throw new ArgumentException($"Unknown step '{step}'.", nameof(step));

    public async Task Save(TenantId tenant, StepSetting setting, CancellationToken ct)
    {
        PipelineStepCatalog.Validate(setting);
        var row = await db.StepSettings.FindAsync([tenant.Provider, tenant.UserId, setting.Step], ct);
        if (row is null)
        {
            db.StepSettings.Add(row = new StepSettingRow { Provider = tenant.Provider, UserId = tenant.UserId, Step = setting.Step });
        }

        (row.Enabled, row.Model) = (setting.Enabled, setting.Model);
        await db.SaveChangesAsync(ct);
    }
}
