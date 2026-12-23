using Tatl.Core;

namespace Tatl.Host.Tests;

/// <summary>The part of the user store that the access decision and the access requests use. PostgresUserStoreTests cover the real one.</summary>
public sealed class MemoryUsers : IUserStore
{
    private readonly Lock gate = new();
    public List<AppUser> Rows { get; } = [];

    /// <summary>While true, every read fails, as with a database that is down.</summary>
    public volatile bool Down;

    /// <summary>Runs inside each read, before the token is checked.</summary>
    public Action? Reading;

    public Task<IReadOnlyList<AppUser>> List(CancellationToken ct)
    {
        Reading?.Invoke();
        ct.ThrowIfCancellationRequested();
        ThrowIfDown();
        lock (gate) return Task.FromResult<IReadOnlyList<AppUser>>([.. Rows]);
    }

    public Task<int> Seed(IReadOnlyList<AppUser> users, CancellationToken ct)
    {
        ThrowIfDown();
        lock (gate)
        {
            if (Rows.Any(u => u.Status is UserStatus.Active or UserStatus.Blocked)) return Task.FromResult(0);
            foreach (var user in users)
            {
                var i = Rows.FindIndex(u => u.Provider == user.Provider && u.UserId == user.UserId);
                if (i < 0) Rows.Add(user);
                else Rows[i] = Rows[i] with { Status = user.Status, Role = user.Role };
            }
            return Task.FromResult(users.Count);
        }
    }

    public Task<UserChange> SetStatus(string provider, string userId, UserStatus status, CancellationToken ct) =>
        Change(provider, userId, u => u with { Status = status });

    public Task SetNames(string provider, string userId, string? login, string? displayName, CancellationToken ct) =>
        Change(provider, userId, u => u with { Login = login, DisplayName = displayName });

    public Task<AppUser?> Get(string provider, string userId, CancellationToken ct)
    {
        ThrowIfDown();
        lock (gate) return Task.FromResult(Rows.FirstOrDefault(u => u.Provider == provider && u.UserId == userId));
    }

    public Task Add(AppUser user, CancellationToken ct)
    {
        ThrowIfDown();
        lock (gate)
        {
            var i = Rows.FindIndex(u => u.Provider == user.Provider && u.UserId == user.UserId);
            if (i < 0) Rows.Add(user);
            else if (Rows[i].Status != UserStatus.Active)
                Rows[i] = Rows[i] with { Status = UserStatus.Active, Role = user.Role, Login = user.Login ?? Rows[i].Login, DisplayName = user.DisplayName ?? Rows[i].DisplayName };
            return Task.CompletedTask;
        }
    }

    public Task<UserChange> SetRole(string provider, string userId, UserRole role, CancellationToken ct) =>
        Change(provider, userId, u => u with { Role = role });

    private static bool IsActiveAdmin(AppUser u) => u is { Role: UserRole.Admin, Status: UserStatus.Active };

    private Task<UserChange> Change(string provider, string userId, Func<AppUser, AppUser> change)
    {
        ThrowIfDown();
        lock (gate)
        {
            var i = Rows.FindIndex(u => u.Provider == provider && u.UserId == userId);
            if (i < 0) return Task.FromResult(UserChange.NotFound);
            var changed = change(Rows[i]);
            if (IsActiveAdmin(Rows[i]) && !IsActiveAdmin(changed) && Rows.Count(IsActiveAdmin) == 1) return Task.FromResult(UserChange.LastAdmin);
            Rows[i] = changed;
            return Task.FromResult(UserChange.Done);
        }
    }

    private void ThrowIfDown()
    {
        if (Down) throw new InvalidOperationException("The database is down.");
    }

    public Task<bool> Request(AppUser user, int maxOpen, CancellationToken ct)
    {
        ThrowIfDown();
        lock (gate)
        {
            if (Rows.Any(u => u.Provider == user.Provider && u.UserId == user.UserId)) return Task.FromResult(true);
            if (Rows.Count(u => u.Status == UserStatus.Requested) >= maxOpen) return Task.FromResult(false);
            Rows.Add(user with { Role = UserRole.User, Status = UserStatus.Requested });
            return Task.FromResult(true);
        }
    }

    public Task<UserChange> Remove(string provider, string userId, CancellationToken ct)
    {
        ThrowIfDown();
        lock (gate)
        {
            return Task.FromResult(Rows.RemoveAll(u => u.Provider == provider && u.UserId == userId
                && u.Status is UserStatus.Blocked or UserStatus.Declined) == 0 ? UserChange.NotFound : UserChange.Done);
        }
    }
}
