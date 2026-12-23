using Tatl.Core;

namespace Tatl.Pipeline;

/// <summary>Speaker names of a joined recording, taken from its parts by time overlap. Pure: no I/O.</summary>
public static class JoinNames
{
    /// <summary>For each joined label: the name most often spoken at the same moment in the parts, weighted by overlap ms. Ties and no overlap give no entry.</summary>
    public static IReadOnlyDictionary<string, string> Propose(
        IReadOnlyList<Phrase> joined,
        IReadOnlyList<(JoinPart Part, IReadOnlyList<Phrase> Phrases, IReadOnlyDictionary<string, string?> Names)> parts) =>
        Match(joined, parts).ToDictionary(m => m.Key, m => m.Value.Name);

    /// <summary>As <see cref="Propose"/>, plus the part where that name overlaps the label the longest.</summary>
    internal static Dictionary<string, (string Name, JoinPart Part)> Match(
        IReadOnlyList<Phrase> joined,
        IReadOnlyList<(JoinPart Part, IReadOnlyList<Phrase> Phrases, IReadOnlyDictionary<string, string?> Names)> parts)
    {
        // The part phrases on the time line of the joined audio, only those with a name.
        var named = parts.SelectMany(p => p.Phrases.Select(f =>
                (p.Part, Name: Label(f) is { } l ? p.Names.GetValueOrDefault(l) : null, Start: f.OffsetMs + p.Part.OffsetMs, End: f.OffsetMs + p.Part.OffsetMs + f.DurationMs)))
            .Where(f => !string.IsNullOrWhiteSpace(f.Name))
            .ToList();

        var result = new Dictionary<string, (string, JoinPart)>();
        foreach (var group in joined.Where(f => f.Speaker is not null).GroupBy(f => Label(f)!))
        {
            var totals = group
                .SelectMany(j => named.Select(n => (n.Name, n.Part, Ms: Math.Min(j.OffsetMs + j.DurationMs, n.End) - Math.Max(j.OffsetMs, n.Start))))
                .Where(o => o.Ms > 0)
                .GroupBy(o => o.Name!, StringComparer.OrdinalIgnoreCase)
                .Select(g => (Name: g.Key, Ms: g.Sum(o => o.Ms), Part: g.GroupBy(o => o.Part).MaxBy(x => x.Sum(o => o.Ms))!.Key))
                .OrderByDescending(t => t.Ms)
                .Take(2)
                .ToList();
            if (totals.Count == 1 || (totals.Count == 2 && totals[0].Ms > totals[1].Ms)) result[group.Key] = (totals[0].Name, totals[0].Part);
        }

        return result;
    }

    private static string? Label(Phrase phrase) => phrase.Speaker is { } s ? $"Guest-{s}" : null;
}
