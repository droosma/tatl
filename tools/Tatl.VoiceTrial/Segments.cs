using Tatl.Pipeline;

namespace Tatl.VoiceTrial;

public static class Segments
{
    /// <summary>Per named label: the spans (ms) of its phrases >= minMs, longest first, until totalMs is reached.</summary>
    public static IReadOnlyDictionary<string, IReadOnlyList<(long StartMs, long EndMs)>> Pick(
        IReadOnlyList<Phrase> phrases, IReadOnlyDictionary<string, string?> names, long minMs = 1500, long totalMs = 30_000)
    {
        var picked = new Dictionary<string, IReadOnlyList<(long StartMs, long EndMs)>>();
        foreach (var (label, name) in names)
        {
            if (name is null) continue;

            var spans = new List<(long StartMs, long EndMs)>();
            var left = totalMs;
            foreach (var phrase in phrases
                .Where(p => $"Guest-{p.Speaker}" == label && p.DurationMs >= minMs)
                .OrderByDescending(p => p.DurationMs))
            {
                if (left <= 0) break;
                var length = Math.Min(phrase.DurationMs, left);
                spans.Add((phrase.OffsetMs, phrase.OffsetMs + length));
                left -= length;
            }

            if (spans.Count > 0) picked[label] = spans;
        }

        return picked;
    }
}
