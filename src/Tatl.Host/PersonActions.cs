using System.Collections.Concurrent;

namespace Tatl.Host;

/// <summary>
/// The persons for whom a clear of the data or a request that gives access runs, so that these exclude each other.
/// In memory is enough: one host process serves the API, and a restart ends the clear as well.
/// </summary>
public sealed class PersonActions
{
    private readonly ConcurrentDictionary<(string Provider, string UserId), Entry> running = new();

    /// <summary>Null when such an action already runs for this person. Dispose ends the action.</summary>
    public IDisposable? TryEnter(string provider, string userId)
    {
        var entry = new Entry(this, (provider, userId));
        return running.TryAdd((provider, userId), entry) ? entry : null;
    }

    /// <summary>The answer to a request that could not enter.</summary>
    public static IResult Refused() => Results.Json(new { reason = "clearing" }, statusCode: StatusCodes.Status409Conflict);

    private sealed class Entry(PersonActions owner, (string Provider, string UserId) person) : IDisposable
    {
        // Removes only its own entry, so a second Dispose does not end a later action.
        public void Dispose() => owner.running.TryRemove(KeyValuePair.Create(person, this));
    }
}
