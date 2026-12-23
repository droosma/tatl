using Tatl.Core;

namespace Tatl.Host.Tests;

/// <summary>The part of the user store that the access decision uses. PostgresUserStoreTests cover the real one.</summary>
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
            if (Rows.Count > 0) return Task.FromResult(0);
            Rows.AddRange(users);
            return Task.FromResult(users.Count);
        }
    }

    public Task<UserChange> SetStatus(string provider, string userId, UserStatus status, CancellationToken ct) =>
        Change(provider, userId, u => u with { Status = status });

    public Task SetNames(string provider, string userId, string? login, string? displayName, CancellationToken ct) =>
        Change(provider, userId, u => u with { Login = login, DisplayName = displayName });

    private Task<UserChange> Change(string provider, string userId, Func<AppUser, AppUser> change)
    {
        ThrowIfDown();
        lock (gate)
        {
            var i = Rows.FindIndex(u => u.Provider == provider && u.UserId == userId);
            if (i < 0) return Task.FromResult(UserChange.NotFound);
            Rows[i] = change(Rows[i]);
            return Task.FromResult(UserChange.Done);
        }
    }

    private void ThrowIfDown()
    {
        if (Down) throw new InvalidOperationException("The database is down.");
    }

    public Task<AppUser?> Get(string provider, string userId, CancellationToken ct) => throw new NotSupportedException();
    public Task Add(AppUser user, CancellationToken ct) => throw new NotSupportedException();
    public Task<bool> Request(AppUser user, int maxOpen, CancellationToken ct) => throw new NotSupportedException();
    public Task<UserChange> SetRole(string provider, string userId, UserRole role, CancellationToken ct) => throw new NotSupportedException();
    public Task<UserChange> Remove(string provider, string userId, CancellationToken ct) => throw new NotSupportedException();
}
