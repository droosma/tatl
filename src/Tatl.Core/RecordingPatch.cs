using System.Text.RegularExpressions;

namespace Tatl.Core;

/// <summary>A partial edit. A null member leaves the stored value unchanged.</summary>
public sealed record RecordingPatch(DateTimeOffset? RecordedAt, string? Title, IReadOnlyList<string>? Attendees,
    IReadOnlyList<string>? Tags, string? Locales);

public static partial class RecordingValidator
{
    [GeneratedRegex(@"^[a-z]{2}-[A-Z]{2}$")]
    private static partial Regex Locale();

    /// <summary>Each error reads "field: message".</summary>
    public static IReadOnlyList<string> Validate(RecordingPatch patch)
    {
        var errors = new List<string>();
        if (patch.Title is { } title && (title.Trim().Length is 0 || title.Length > 200))
            errors.Add("title: must be 1 to 200 characters.");
        if (patch.Attendees is { } attendees)
        {
            if (attendees.Count > 30) errors.Add("attendees: at most 30.");
            if (attendees.Any(a => a is null || a.Trim().Length is 0 || a.Length > 50)) errors.Add("attendees: each must be 1 to 50 characters.");
        }
        if (patch.Tags is { } tags)
        {
            if (tags.Count > 20) errors.Add("tags: at most 20.");
            if (tags.Any(t => t is null || t.Length is 0 || t.Length > 50)) errors.Add("tags: each must be 1 to 50 characters.");
            if (tags.Any(t => t is not null && (t != t.Trim() || t != t.ToLowerInvariant()))) errors.Add("tags: must be trimmed and lower-case.");
        }
        if (patch.Locales is { } locales && !locales.Split(',').All(l => Locale().IsMatch(l)))
            errors.Add("locales: use a comma list such as nl-NL,en-US.");
        return errors;
    }
}
