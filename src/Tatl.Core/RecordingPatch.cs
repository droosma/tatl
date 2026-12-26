using System.Text.RegularExpressions;

namespace Tatl.Core;

/// <summary>A partial edit. A null member leaves the stored value unchanged. <c>ClearRecordedAt</c> sets RecordedAt to null. <c>ClearTypeId</c> sets TypeId to null. <c>Processed</c> sets or clears the owner's processed mark.</summary>
public sealed record RecordingPatch(DateTimeOffset? RecordedAt, bool ClearRecordedAt, string? Title, IReadOnlyList<string>? Attendees,
    IReadOnlyList<string>? Tags, string? Locales, Guid? TypeId = null, bool ClearTypeId = false, bool? Processed = null);

public static partial class RecordingValidator
{
    [GeneratedRegex(@"^[a-z]{2}-[A-Z]{2}$")]
    private static partial Regex Locale();

    /// <summary>"nl-NL, en-US" becomes "nl-NL,en-US".</summary>
    public static string NormalizeLocales(string locales) => string.Join(",", locales.Split(',').Select(l => l.Trim()));

    /// <summary>Each error reads "field: message".</summary>
    public static IReadOnlyList<string> Validate(RecordingPatch patch, bool anyTagCase = false)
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
            if (!anyTagCase && tags.Any(t => t is not null && (t != t.Trim() || t != t.ToLowerInvariant()))) errors.Add("tags: must be trimmed and lower-case.");
        }
        if (patch.Locales is { } locales && !NormalizeLocales(locales).Split(',').All(l => Locale().IsMatch(l)))
            errors.Add("locales: use a comma list such as nl-NL,en-US.");
        return errors;
    }
}
