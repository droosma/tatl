using System.Text.RegularExpressions;

namespace Tatl.Core;

public sealed record SpeakerLine(int Line, string Label, string Text);

/// <summary>A line of one speaker plus the line before and after it.</summary>
public sealed record Excerpt(string Label, int Line, IReadOnlyList<SpeakerLine> Context);

/// <summary>Label to name. A null name keeps the label.</summary>
public sealed record SpeakerMap(IReadOnlyDictionary<string, string?> Names);

public static partial class Speakers
{
    [GeneratedRegex(@"^\[([^\]\r\n]+)\]:[ \t]*(.*)$")]
    private static partial Regex LabelLine();

    /// <summary>The lines that start with "[Label]:". Line numbers start at 1.</summary>
    public static IReadOnlyList<SpeakerLine> Parse(string transcript)
    {
        var lines = new List<SpeakerLine>();
        var n = 0;
        foreach (var raw in transcript.Split('\n'))
        {
            n++;
            var m = LabelLine().Match(raw.TrimEnd('\r'));
            if (m.Success) lines.Add(new SpeakerLine(n, m.Groups[1].Value, m.Groups[2].Value));
        }
        return lines;
    }

    public static IReadOnlyList<string> GuestLabels(string transcript) =>
        Parse(transcript).Select(l => l.Label).Where(l => l.StartsWith("Guest-", StringComparison.Ordinal)).Distinct().ToList();

    /// <summary>Longest lines of the label first (ties: earlier line), skip/take for paging.</summary>
    public static IReadOnlyList<Excerpt> Pick(string transcript, string label, int skip, int take = 5)
    {
        var all = Parse(transcript);
        return all.Select((l, i) => (l, i)).Where(x => x.l.Label == label)
            .OrderByDescending(x => x.l.Text.Length).ThenBy(x => x.l.Line)
            .Skip(skip).Take(take)
            .Select(x => new Excerpt(label, x.l.Line, all.Skip(Math.Max(0, x.i - 1)).Take(x.i == 0 ? 2 : 3).ToList()))
            .ToList();
    }

    /// <summary>"[Guest-1]:" becomes "[Ann]:" at line start only. A null or empty name keeps the label.</summary>
    public static string ApplyNames(string transcript, SpeakerMap map) =>
        string.Join('\n', transcript.Split('\n').Select(raw =>
        {
            var m = LabelLine().Match(raw.TrimEnd('\r'));
            return m.Success && map.Names.TryGetValue(m.Groups[1].Value, out var name) && !string.IsNullOrWhiteSpace(name)
                ? $"[{name}]:{raw[(m.Groups[1].Length + 3)..]}" : raw;
        }));
}

/// <summary>The one rule for "start the Speakers step on a finished recording" (#435). The save, the recording view and the bulk dialog use it.</summary>
public static class SpeakerStart
{
    private static bool Same(string? a, string? b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    /// <summary>The map entries that still give a label to a present attendee.</summary>
    public static Dictionary<string, string> Effective(IReadOnlyDictionary<string, string?> map, IReadOnlyList<string> attendees) =>
        map.Where(p => !string.IsNullOrWhiteSpace(p.Value) && attendees.Any(a => Same(a, p.Value))).ToDictionary(p => p.Key, p => p.Value!);

    public static List<string> Unnamed(IEnumerable<string> labels, IReadOnlyDictionary<string, string?> map, IReadOnlyList<string> attendees)
    {
        var named = Effective(map, attendees);
        return [.. labels.Where(l => !named.ContainsKey(l))];
    }

    /// <summary>A save changed the attendees of a Done recording. The caller checks the state and the step setting.</summary>
    public static bool OnSave(IReadOnlyList<string> before, IReadOnlyList<string> after, IReadOnlyList<string> labels, IReadOnlyDictionary<string, string?> map)
    {
        if (after.Count == 0 || labels.Count == 0) return false;
        var lost = before.Where(b => !after.Any(a => Same(a, b)))
            .Any(g => labels.Any(l => map.TryGetValue(l, out var n) && Same(n, g)));
        var added = after.Any(a => !before.Any(b => Same(a, b)));
        return lost || (added && Unnamed(labels, map, after).Count > 0);
    }

    /// <summary>The button "Match speakers": the step never ran, there are attendees and a label without a name.</summary>
    public static bool NeverAsked(IReadOnlyList<string> attendees, IReadOnlyList<string> labels, IReadOnlyDictionary<string, string?> map) =>
        attendees.Count > 0 && Unnamed(labels, map, attendees).Count > 0;
}
