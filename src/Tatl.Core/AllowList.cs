namespace Tatl.Core;

/// <summary>
/// The logged-in user as the host gives it to the endpoint code.
/// <paramref name="UserId"/> is the immutable id. <paramref name="DisplayName"/> is for display only.
/// </summary>
public sealed record CallerIdentity(string Provider, string UserId, string? DisplayName);

public enum Access
{
    /// <summary>No identity: respond 401.</summary>
    Unauthenticated,

    /// <summary>Logged in, but not on the allow-list (or the list is empty): respond 403.</summary>
    Forbidden,

    /// <summary>Logged in and on the allow-list.</summary>
    Allowed,
}

/// <summary>
/// The setting Auth:AllowedUsers, which only fills a user store without people (the Host's UserAccess decides who may enter): comma-separated <c>provider:userId</c> entries,
/// for example <c>github:12345678</c>. The user id is the text after the first colon. Entries without a provider or a user id are ignored.
/// </summary>
public sealed class AllowList
{
    private readonly List<(string Provider, string UserId)> entries;

    private AllowList(List<(string, string)> entries) => this.entries = entries;

    public bool IsEmpty => entries.Count == 0;

    /// <summary>The entries in the order of the setting, without doubles.</summary>
    public IReadOnlyList<(string Provider, string UserId)> Entries => entries;

    public static AllowList Parse(string? setting)
    {
        var entries = new List<(string, string)>();
        foreach (var entry in setting?.Split(',') ?? [])
        {
            if (entry.Split(':', 2, StringSplitOptions.TrimEntries) is [{ Length: > 0 } provider, { Length: > 0 } userId]
                && !entries.Contains((provider, userId)))
            {
                entries.Add((provider, userId));
            }
        }

        return new AllowList(entries);
    }

    /// <summary>The provider and the user id must match exactly (ordinal, case-sensitive). Ids are opaque.</summary>
    public Access Check(CallerIdentity? caller) =>
        caller is null ? Access.Unauthenticated
        : entries.Contains((caller.Provider, caller.UserId)) ? Access.Allowed
        : Access.Forbidden;
}
