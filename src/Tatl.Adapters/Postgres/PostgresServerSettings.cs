using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

public sealed class ServerSettingRow
{
    public string Name { get; set; } = "";
    public string Value { get; set; } = "";
    public bool Protected { get; set; }
    public DateTimeOffset UpdatedAt { get; set; }
}

public sealed class SetupStateRow
{
    public int Id { get; set; }
    public string? KeyHash { get; set; }
    public DateTimeOffset? KeyExpiresAt { get; set; }
    public long Epoch { get; set; }
    public DateTimeOffset? DoneAt { get; set; }
}

public sealed class PostgresServerSettings(TatlDbContext db, IDataProtectionProvider provider,
    ILogger<PostgresServerSettings> logger, TimeProvider? time = null) : IServerSettings
{
    private const string Purpose = "Tatl.ServerSetting.v1";
    private const string KeyAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 characters: 5 bits each
    private const int KeyLength = 16;
    private readonly TimeProvider clock = time ?? TimeProvider.System;

    public async Task<IReadOnlyDictionary<string, string>> Load(CancellationToken ct)
    {
        var values = new Dictionary<string, string>();
        foreach (var row in await db.ServerSettings.AsNoTracking().Where(r => ServerSettingNames.All.Contains(r.Name)).ToListAsync(ct))
        {
            if (!row.Protected)
            {
                values[row.Name] = row.Value;
                continue;
            }

            try
            {
                values[row.Name] = Protector(row.Name).Unprotect(row.Value);
            }
            catch (CryptographicException)
            {
                logger.LogWarning("The stored setting {Setting} does not decrypt. Save it again.", row.Name);
            }
        }

        return values;
    }

    public async Task Save(IReadOnlyDictionary<string, string> values, CancellationToken ct)
    {
        if (values.Keys.FirstOrDefault(n => !ServerSettingNames.All.Contains(n)) is { } unknown)
        {
            throw new ArgumentException($"'{unknown}' is not a server setting.", nameof(values));
        }

        foreach (var (name, value) in values)
        {
            var row = await db.ServerSettings.FindAsync([name], ct);
            if (row is null)
            {
                db.ServerSettings.Add(row = new ServerSettingRow { Name = name });
            }

            row.Protected = ServerSettingNames.IsSecret(name);
            row.Value = row.Protected ? Protector(name).Protect(value) : value;
            row.UpdatedAt = clock.GetUtcNow();
        }

        await db.SaveChangesAsync(ct);
    }

    public async Task<SetupState> Setup(CancellationToken ct) =>
        await Row(ct) is { } row
            ? new SetupState(row.DoneAt is not null, row.Epoch.ToString(System.Globalization.CultureInfo.InvariantCulture), row.KeyExpiresAt)
            : new SetupState(false, null, null);

    public async Task<string> NewKey(TimeSpan lifetime, CancellationToken ct)
    {
        var key = RandomNumberGenerator.GetString(KeyAlphabet, KeyLength);
        var hash = Convert.ToHexString(Hash(key));
        var expires = clock.GetUtcNow() + lifetime;
        await db.Database.ExecuteSqlAsync(
            $"INSERT INTO setup_state (id, key_hash, key_expires_at, epoch, done_at) VALUES (1, {hash}, {expires}, 1, NULL) ON CONFLICT (id) DO UPDATE SET key_hash = excluded.key_hash, key_expires_at = excluded.key_expires_at, epoch = setup_state.epoch + 1, done_at = NULL", ct);
        return string.Join('-', key.Chunk(4).Select(group => new string(group)));
    }

    public async Task<SetupKeyResult> CheckKey(string key, CancellationToken ct)
    {
        if (await Row(ct) is not { KeyHash: { } stored } row)
        {
            return SetupKeyResult.Closed;
        }

        var typed = key.Replace("-", "").Trim().ToUpperInvariant();
        if (!CryptographicOperations.FixedTimeEquals(Hash(typed), Convert.FromHexString(stored)))
        {
            return SetupKeyResult.Wrong;
        }

        return row.KeyExpiresAt > clock.GetUtcNow() ? SetupKeyResult.Ok : SetupKeyResult.Expired;
    }

    public Task CompleteSetup(CancellationToken ct)
    {
        var now = clock.GetUtcNow();
        return db.Database.ExecuteSqlAsync(
            $"INSERT INTO setup_state (id, key_hash, key_expires_at, epoch, done_at) VALUES (1, NULL, NULL, 1, {now}) ON CONFLICT (id) DO UPDATE SET key_hash = NULL, key_expires_at = NULL, epoch = setup_state.epoch + 1, done_at = excluded.done_at", ct);
    }

    public async Task<bool> FinishSetup(AppUser admin, string epoch, CancellationToken ct)
    {
        var expected = long.Parse(epoch, System.Globalization.CultureInfo.InvariantCulture);
        var now = clock.GetUtcNow();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        // The row lock makes a second sign-in wait, and then it finds the setup done.
        if (await db.Database.ExecuteSqlAsync(
            $"UPDATE setup_state SET key_hash = NULL, key_expires_at = NULL, epoch = epoch + 1, done_at = {now} WHERE id = 1 AND done_at IS NULL AND epoch = {expected}", ct) == 0)
        {
            return false;
        }

        var role = nameof(UserRole.Admin);
        var status = nameof(UserStatus.Active);
        await db.Database.ExecuteSqlAsync(
            $"INSERT INTO users (provider, user_id, login, display_name, role, status, created_at) VALUES ({admin.Provider}, {admin.UserId}, {admin.Login}, {admin.DisplayName}, {role}, {status}, {now}) ON CONFLICT (provider, user_id) DO UPDATE SET role = excluded.role, status = excluded.status, login = excluded.login, display_name = excluded.display_name", ct);
        await transaction.CommitAsync(ct);
        return true;
    }

    private Task<SetupStateRow?> Row(CancellationToken ct) => db.SetupStates.AsNoTracking().SingleOrDefaultAsync(ct);

    private IDataProtector Protector(string name) => provider.CreateProtector(Purpose, name);

    private static byte[] Hash(string key) => SHA256.HashData(Encoding.UTF8.GetBytes(key));
}
