using System.Text.RegularExpressions;

namespace Tatl.Pipeline;

public sealed record CorrectionChange(int Line, string Before, string After);
public sealed record ChunkResult(IReadOnlyList<string> Lines, IReadOnlyList<CorrectionChange> Changes, IReadOnlyList<int> Skipped);
public sealed record ModelReply(string Text, bool Truncated);

/// <summary>Pure sparse-correction rules ported from the CLI. No I/O: the model call is a delegate.</summary>
public static partial class TranscriptCorrection
{
    public const int ChunkChars = 24_000;
    public const int MaxSplitDepth = 4;
    private const string NoCorrections = "NO_CORRECTIONS";

    [GeneratedRegex(@"^L(\d+):", RegexOptions.None)] private static partial Regex LabelRx();
    [GeneratedRegex(@"^L\d+:\s*(\[[^\]]+\]:)")] private static partial Regex SpeakerRx();
    [GeneratedRegex(@"^L\d+: ?")] private static partial Regex PrefixRx();
    [GeneratedRegex(@"^(L\d+:) ?(.*?)(?=^L\d+:|\z)", RegexOptions.Multiline | RegexOptions.Singleline)] private static partial Regex PatchRx();

    private static string Lf(string s) => s.Replace("\r\n", "\n");

    public static IReadOnlyList<string> Number(string transcript)
    {
        var text = Lf(transcript);
        if (text.EndsWith('\n')) text = text[..^1];
        if (text.Length == 0) return [];
        return text.Split('\n').Select((l, i) => $"L{i + 1:D4}: {l}").ToList();
    }

    public static IReadOnlyList<IReadOnlyList<string>> Split(IReadOnlyList<string> numbered, int maxChars = ChunkChars, int overlapLines = 0)
    {
        var chunks = new List<IReadOnlyList<string>>();
        var current = new List<string>();
        var len = 0;
        foreach (var line in numbered)
        {
            if (len + line.Length + 1 > maxChars && current.Count > 0)
            {
                chunks.Add(current);
                current = overlapLines > 0 ? current.TakeLast(overlapLines).ToList() : [];
                len = current.Sum(l => l.Length + 1);
            }
            current.Add(line);
            len += line.Length + 1;
        }
        if (current.Count > 0) chunks.Add(current);
        return chunks;
    }

    /// <summary>Collapses model-added wrapping so each patch is one line.</summary>
    public static string Normalize(string reply)
    {
        var text = Lf(reply).Trim();
        var matches = PatchRx().Matches(text);
        if (matches.Count == 0 || text[..matches[0].Index].Trim().Length > 0) return text;
        return string.Join("\n", matches.Select(m =>
            $"{m.Groups[1].Value} {string.Join(" ", m.Groups[2].Value.Split('\n').Select(p => p.Trim()))}".TrimEnd()));
    }

    private static int LineNumber(string line) => int.Parse(LabelRx().Match(line).Groups[1].Value);

    /// <summary>Null when the reply breaks a rule.</summary>
    public static ChunkResult? Apply(IReadOnlyList<string> chunk, string reply)
    {
        var text = Normalize(reply);
        if (text == NoCorrections) return new ChunkResult(chunk, [], []);

        var originals = new Dictionary<string, string>();
        foreach (var l in chunk) originals[LabelRx().Match(l).Value] = l;

        var patches = new Dictionary<string, string>();
        foreach (var p in text.Split('\n'))
        {
            var label = LabelRx().Match(p).Value;
            if (label.Length == 0 || !originals.TryGetValue(label, out var original) || !patches.TryAdd(label, p)) return null;
            if (p.Length > 2 * original.Length + 40) return null;
            var speaker = SpeakerRx().Match(original);
            if (speaker.Success)
            {
                var patchSpeaker = SpeakerRx().Match(p);
                if (!patchSpeaker.Success || patchSpeaker.Groups[1].Value != speaker.Groups[1].Value) return null;
                if (p[(patchSpeaker.Groups[1].Index + patchSpeaker.Groups[1].Length)..].Trim().Length == 0) return null;
            }
            else if (PrefixRx().Replace(p, "").Trim().Length == 0) return null;
        }

        var lines = new List<string>();
        var changes = new List<CorrectionChange>();
        foreach (var l in chunk)
        {
            var label = LabelRx().Match(l).Value;
            if (patches.TryGetValue(label, out var patch) && patch != l)
            {
                changes.Add(new CorrectionChange(LineNumber(l), l, patch));
                lines.Add(patch);
            }
            else lines.Add(l);
        }
        if (chunk.Count >= 10 && changes.Count * 2 > chunk.Count) return null;
        return new ChunkResult(lines, changes, []);
    }

    public static async Task<ChunkResult> CorrectChunk(IReadOnlyList<string> chunk,
        Func<string, CancellationToken, Task<ModelReply>> ask, CancellationToken ct, int depth = 0)
    {
        var reply = await ask(string.Join("\n", chunk), ct);
        if (!reply.Truncated && Apply(chunk, reply.Text) is { } ok) return ok;

        if (depth >= MaxSplitDepth || chunk.Count < 2)
            return new ChunkResult(chunk, [], chunk.Select(LineNumber).ToList());

        var mid = chunk.Count / 2;
        var first = await CorrectChunk(chunk.Take(mid).ToList(), ask, ct, depth + 1);
        var second = await CorrectChunk(chunk.Skip(mid).ToList(), ask, ct, depth + 1);
        return new ChunkResult([.. first.Lines, .. second.Lines], [.. first.Changes, .. second.Changes], [.. first.Skipped, .. second.Skipped]);
    }

    /// <summary>Removes the Lxxxx labels. Pass finalNewline when the source transcript ended with one.</summary>
    public static string Unnumber(IEnumerable<string> lines, bool finalNewline = false) =>
        string.Join("\n", lines.Select(l => PrefixRx().Replace(l, ""))) + (finalNewline ? "\n" : "");
}
