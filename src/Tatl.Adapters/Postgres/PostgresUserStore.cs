using Microsoft.EntityFrameworkCore;
using Tatl.Core;

namespace Tatl.Adapters.Postgres;

public sealed class UserRow
{
    public string Provider { get; set; } = "";
    public string UserId { get; set; } = "";
    public string? Login { get; set; }
    public string? DisplayName { get; set; }
    public UserRole Role { get; set; }
    public UserStatus Status { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

/// <summary>
/// Every change that depends on other rows (the last admin, the open requests, the empty table) runs in one transaction
/// that first locks the table against other writers, so two changes at the same time run one after the other. Reads do not wait.
/// </summary>
public sealed class PostgresUserStore(TatlDbContext db) : IUserStore
{
    public async Task<IReadOnlyList<AppUser>> List(CancellationToken ct) =>
        [.. (await db.Users.AsNoTracking().OrderBy(r => r.CreatedAt).ThenBy(r => r.Provider).ThenBy(r => r.UserId).ToListAsync(ct)).Select(ToUser)];

    public async Task<AppUser?> Get(string provider, string userId, CancellationToken ct) =>
        await Row(provider, userId).AsNoTracking().FirstOrDefaultAsync(ct) is { } row ? ToUser(row) : null;

    public Task Add(AppUser user, CancellationToken ct) => Locked(async () =>
    {
        var existing = await Row(user.Provider, user.UserId).AsNoTracking().FirstOrDefaultAsync(ct);
        if (existing is null)
        {
            await Insert([user], ct);
        }
        else if (existing.Status != UserStatus.Active)
        {
            // The role comes from this add: a blocked admin who is added as a user does not get the admin role back.
            await Row(user.Provider, user.UserId).ExecuteUpdateAsync(s => s
                .SetProperty(r => r.Status, UserStatus.Active)
                .SetProperty(r => r.Role, user.Role)
                .SetProperty(r => r.Login, r => user.Login ?? r.Login)
                .SetProperty(r => r.DisplayName, r => user.DisplayName ?? r.DisplayName), ct);
        }

        return true;
    }, ct);

    public Task<bool> Request(AppUser user, int maxOpen, CancellationToken ct) => Locked(async () =>
    {
        if (await Row(user.Provider, user.UserId).AnyAsync(ct))
        {
            return true;
        }

        if (await db.Users.CountAsync(r => r.Status == UserStatus.Requested, ct) >= maxOpen)
        {
            return false;
        }

        await Insert([user with { Role = UserRole.User, Status = UserStatus.Requested }], ct);
        return true;
    }, ct);

    public Task<UserChange> SetRole(string provider, string userId, UserRole role, CancellationToken ct) =>
        Change(provider, userId, row => row.Role = role, ct);

    public Task<UserChange> SetStatus(string provider, string userId, UserStatus status, CancellationToken ct) =>
        Change(provider, userId, row => row.Status = status, ct);

    public async Task<UserChange> Remove(string provider, string userId, CancellationToken ct) =>
        await Row(provider, userId).Where(r => r.Status == UserStatus.Blocked || r.Status == UserStatus.Declined).ExecuteDeleteAsync(ct) == 0
            ? UserChange.NotFound
            : UserChange.Done;

    public Task SetNames(string provider, string userId, string? login, string? displayName, CancellationToken ct) =>
        Row(provider, userId).ExecuteUpdateAsync(s => s.SetProperty(r => r.Login, login).SetProperty(r => r.DisplayName, displayName), ct);

    public Task<int> Seed(IReadOnlyList<AppUser> users, CancellationToken ct) => Locked(async () =>
    {
        // An access request can reach the table before the first seed. It must not keep the listed people out.
        if (await db.Users.AnyAsync(r => r.Status == UserStatus.Active || r.Status == UserStatus.Blocked, ct))
        {
            return 0;
        }

        List<AppUser> added = [];
        foreach (var user in users)
        {
            var updated = await Row(user.Provider, user.UserId).ExecuteUpdateAsync(s => s
                .SetProperty(r => r.Status, user.Status)
                .SetProperty(r => r.Role, user.Role), ct);
            if (updated == 0)
            {
                added.Add(user);
            }
        }

        await Insert(added, ct);
        return users.Count;
    }, ct);

    /// <summary>Applies <paramref name="change"/> to the row, unless it takes away the last active admin.</summary>
    private Task<UserChange> Change(string provider, string userId, Action<UserRow> change, CancellationToken ct) => Locked(async () =>
    {
        var row = await Row(provider, userId).AsNoTracking().FirstOrDefaultAsync(ct);
        if (row is null)
        {
            return UserChange.NotFound;
        }

        var wasActiveAdmin = IsActiveAdmin(row);
        change(row);
        if (wasActiveAdmin && !IsActiveAdmin(row)
            && await db.Users.CountAsync(r => r.Role == UserRole.Admin && r.Status == UserStatus.Active, ct) == 1)
        {
            return UserChange.LastAdmin;
        }

        await Row(provider, userId).ExecuteUpdateAsync(s => s.SetProperty(r => r.Role, row.Role).SetProperty(r => r.Status, row.Status), ct);
        return UserChange.Done;
    }, ct);

    private static bool IsActiveAdmin(UserRow row) => row is { Role: UserRole.Admin, Status: UserStatus.Active };

    private IQueryable<UserRow> Row(string provider, string userId) => db.Users.Where(r => r.Provider == provider && r.UserId == userId);

    private async Task<T> Locked<T>(Func<Task<T>> work, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlAsync($"LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE", ct);
        var result = await work();
        await transaction.CommitAsync(ct);
        return result;
    }

    private async Task Insert(IReadOnlyList<AppUser> users, CancellationToken ct)
    {
        List<UserRow> rows = [.. users.Select(u => new UserRow
        {
            Provider = u.Provider, UserId = u.UserId, Login = u.Login, DisplayName = u.DisplayName,
            Role = u.Role, Status = u.Status, CreatedAt = u.CreatedAt.ToUniversalTime(),
        })];
        db.Users.AddRange(rows);
        await db.SaveChangesAsync(ct);
        rows.ForEach(r => db.Entry(r).State = EntityState.Detached); // the later writes bypass the change tracker
    }

    private static AppUser ToUser(UserRow r) => new(r.Provider, r.UserId, r.Login, r.DisplayName, r.Role, r.Status, r.CreatedAt);
}
