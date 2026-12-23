namespace Tatl.Core;

public enum UserRole { User, Admin }

public enum UserStatus { Active, Blocked, Requested, Declined }

/// <summary>A user of Tatl. The identity is <paramref name="Provider"/> and <paramref name="UserId"/>; the names are for display only.</summary>
public sealed record AppUser(string Provider, string UserId, string? Login, string? DisplayName, UserRole Role, UserStatus Status, DateTimeOffset CreatedAt);

/// <summary>The result of a change. <see cref="LastAdmin"/>: refused, because no active admin would be left.</summary>
public enum UserChange { Done, NotFound, LastAdmin }

/// <summary>The rows of one user in the database, apart from the user row itself.</summary>
public interface IUserDataStore
{
    /// <summary>Deletes every row of the tenant in one transaction. The user row stays.</summary>
    Task DeleteRows(TenantId tenant, CancellationToken ct);
}

/// <summary>Who exists and which change is allowed.</summary>
public interface IUserStore
{
    Task<IReadOnlyList<AppUser>> List(CancellationToken ct);

    Task<AppUser?> Get(string provider, string userId, CancellationToken ct);

    /// <summary>Stores a new user as given. A Requested, Declined or Blocked row becomes Active; an Active row stays as it is.</summary>
    Task Add(AppUser user, CancellationToken ct);

    /// <summary>Stores an access request (role User, status Requested). No effect on a row that exists. False when a new request would pass <paramref name="maxOpen"/> open requests.</summary>
    Task<bool> Request(AppUser user, int maxOpen, CancellationToken ct);

    Task<UserChange> SetRole(string provider, string userId, UserRole role, CancellationToken ct);

    Task<UserChange> SetStatus(string provider, string userId, UserStatus status, CancellationToken ct);

    /// <summary>Removes a Blocked or Declined row. Any other row gives <see cref="UserChange.NotFound"/>.</summary>
    Task<UserChange> Remove(string provider, string userId, CancellationToken ct);

    Task SetNames(string provider, string userId, string? login, string? displayName, CancellationToken ct);

    /// <summary>
    /// Stores the users only when nobody is active or blocked yet: access requests do not count, and a listed person who asked becomes active.
    /// Returns the number stored.
    /// </summary>
    Task<int> Seed(IReadOnlyList<AppUser> users, CancellationToken ct);
}
