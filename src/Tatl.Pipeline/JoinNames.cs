using Tatl.Core;

namespace Tatl.Pipeline;

/// <summary>Speaker names of a joined recording, taken from its parts by time overlap. Pure: no I/O.</summary>
public static class JoinNames
{
    /// <summary>For each joined label: the name most often spoken at the same moment in the parts, weighted by overlap ms. An unnamed part speaker competes with the names; when it has the most overlap, on a tie and without overlap there is no entry.</summary>
    public static IReadOnlyDictionary<string, string> Propose(
        IReadOnlyList<Phrase> joined,
        IReadOnlyList<(JoinPart Part, IReadOnlyList<Phrase> Phrases, IReadOnlyDictionary<string, string?> Names)> parts) =>
        Match(joined, parts).ToDictionary(m => m.Key, m => m.Value.Name);

    /// <summary>As <see cref="Propose"/>, plus the part where that name overlaps the label the longest.</summary>
    internal static Dictionary<string, (string Name, JoinPart Part)> Match(
        IReadOnlyList<Phrase> joined,
        IReadOnlyList<(JoinPart Part, IReadOnlyList<Phrase> Phrases, IReadOnlyDictionary<string, string?> Names)> parts)
    {
        // The part phrases with a speaker, on the time line of the joined audio.
        var spoken = parts.SelectMany(p => p.Phrases.Where(f => f.Speaker is not null).Select(f =>
        {
            var label = Label(f)!;
            var name = p.Names.GetValueOrDefault(label);
            if (string.IsNullOrWhiteSpace(name)) name = null;
            // A name counts as one speaker across the parts, an unnamed speaker only within its own part.
            var speaker = name is null ? $"{p.Part.RecordingId}/{label}" : name.ToUpperInvariant();
            var start = f.OffsetMs + p.Part.OffsetMs;
            return (p.Part, Speaker: speaker, Name: name, Start: start, End: start + f.DurationMs);
        })).ToList();

        var result = new Dictionary<string, (string, JoinPart)>();
        foreach (var group in joined.Where(f => f.Speaker is not null).GroupBy(f => Label(f)!))
        {
            var totals = group
                .SelectMany(j => spoken.Select(n => (n.Speaker, n.Name, n.Part, Ms: Math.Min(j.OffsetMs + j.DurationMs, n.End) - Math.Max(j.OffsetMs, n.Start))))
                .Where(o => o.Ms > 0)
                .GroupBy(o => o.Speaker, StringComparer.Ordinal)
                .Select(g => (g.First().Name, Ms: g.Sum(o => o.Ms), Part: g.GroupBy(o => o.Part).MaxBy(x => x.Sum(o => o.Ms))!.Key))
                .OrderByDescending(t => t.Ms)
                .Take(2)
                .ToList();
            if (totals is [{ Name: { } winner } top, ..] && (totals.Count == 1 || top.Ms > totals[1].Ms)) result[group.Key] = (winner, top.Part);
        }

        return result;
    }

    private static string? Label(Phrase phrase) => phrase.Speaker is { } s ? $"Guest-{s}" : null;
}
