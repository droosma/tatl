using System.Collections.Concurrent;

namespace Tatl.Host;

/// <summary>
/// The persons for whom a clear of the data or a request that gives access runs, so that these exclude each other.
/// In memory is enough: one host process serves the API, and a restart ends the clear as well.
/// </summary>
public sealed class PersonActions
{
    private readonly ConcurrentDictionary<(string Provider, string UserId), Entry> running = new();

    /// <summary>
    /// Null when such an action already runs for this person, and then <paramref name="refused"/> is the answer to the
    /// request: <c>clearing</c> when the action that runs is a clear, else <c>busy</c>. Dispose ends the action.
    /// </summary>
    public IDisposable? TryEnter(string provider, string userId, PersonAction action, out IResult? refused)
    {
        var entry = new Entry(this, (provider, userId), action);
        var holder = running.GetOrAdd((provider, userId), entry);
        refused = holder == entry ? null : Results.Json(
            new { reason = holder.Action == PersonAction.Clear ? "clearing" : "busy" }, statusCode: StatusCodes.Status409Conflict);
        return refused is null ? entry : null;
    }

    private sealed class Entry(PersonActions owner, (string Provider, string UserId) person, PersonAction action) : IDisposable
    {
        public PersonAction Action => action;

        // Removes only its own entry, so a second Dispose does not end a later action.
        public void Dispose() => owner.running.TryRemove(KeyValuePair.Create(person, this));
    }
}

/// <summary>What a request does with a person in <see cref="PersonActions"/>.</summary>
public enum PersonAction
{
    Clear,
    GiveAccess,
}
