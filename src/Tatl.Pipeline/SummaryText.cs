using System.Text.RegularExpressions;

namespace Tatl.Pipeline;

public sealed record ContextLine(int Line, string Text);

/// <summary>Pure summary text rules ported from the CLI. No I/O and no model call.</summary>
public static partial class SummaryText
{
    public const int ExtractionChunkChars = 30_000;
    public const int ChunkOverlapLines = 8;

    private const string Marker = @"(?:\d+\.\s*)?\[(?:MATERIAL|TERM|IDENTITY)\]\s*(?:\d+\.\s*)?";

    [GeneratedRegex(@"(?:^|\n)(?:##?\s*\*{0,2}|\*{2})Clarification Questions\*{0,2}\s*\n(.*?)(?=\n##?\s|\n\*{2}[A-Z]|\z)",
        RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex SectionRx();

    [GeneratedRegex(@"^" + Marker + @"(.+?)(?=^" + Marker + @"|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex ItemRx();

    [GeneratedRegex(@"(?:^|\n)##\s*Clarification Questions\s*\n.*?(?=\n##\s|\z)", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex RemoveSectionRx();

    [GeneratedRegex(@"\bL(\d+)\b")] private static partial Regex LineRefRx();

    [GeneratedRegex(@"^(\s*)(?:\[(?:MATERIAL|TERM|IDENTITY)\]\s*(\d+)\.|(\d+)\.\s*\[(?:MATERIAL|TERM|IDENTITY)\])\s*")]
    private static partial Regex MarkerRx();

    [GeneratedRegex(@"\s*\(L\d{4}(?:-L?\d{4})?(?:,\s*L\d{4}(?:-L?\d{4})?)*\)")] private static partial Regex ParenLabelRx();
    [GeneratedRegex(@"\s*[—-]\s*L\d{4}(?:-L?\d{4})?(?:,\s*L\d{4}(?:-L?\d{4})?)*\s*$")] private static partial Regex DashLabelRx();

    private static string Lf(string s) => s.Replace("\r\n", "\n");

    public static IReadOnlyList<string> ExtractQuestions(string summary)
    {
        var match = SectionRx().Match(Lf(summary));
        if (!match.Success) return [];
        var section = match.Groups[1].Value.Trim();
        if (section.Length == 0 || section.Contains("no clarification", StringComparison.OrdinalIgnoreCase)) return [];
        return ItemRx().Matches(section).Select(m => m.Groups[1].Value.Trim()).ToList();
    }

    public static string RemoveQuestionsSection(string summary) =>
        RemoveSectionRx().Replace(Lf(summary), "").TrimEnd();

    public static IReadOnlyList<ContextLine> QuestionContext(string question, string transcript, int radius = 1)
    {
        var lines = Lf(transcript).Split('\n');
        if (lines.Length > 0 && lines[^1].Length == 0) lines = lines[..^1];
        var result = new List<ContextLine>();
        var seen = new HashSet<(int, int)>();
        foreach (var number in LineRefRx().Matches(question).Select(m => int.Parse(m.Groups[1].Value)).Distinct())
        {
            if (number < 1 || number > lines.Length) continue;
            var start = Math.Max(1, number - radius);
            var end = Math.Min(lines.Length, number + radius);
            if (!seen.Add((start, end))) continue;
            for (var i = start; i <= end; i++) result.Add(new ContextLine(i, lines[i - 1]));
        }
        return result;
    }

    private static readonly HashSet<string> Unknown =
        ["unknown", "unkown", "dontknow", "donotknow", "idontknow", "onbekend", "weetikniet", "geenidee"];

    public static bool IsUnknownAnswer(string answer) =>
        Unknown.Contains(new string(answer.ToLowerInvariant().Where(c => c is >= 'a' and <= 'z').ToArray()));

    public static string RemoveCoordinates(string summary)
    {
        var cleaned = new List<string>();
        int? evidence = null;
        var text = Lf(summary);
        if (text.EndsWith('\n')) text = text[..^1];
        foreach (var raw in text.Split('\n'))
        {
            var line = MarkerRx().Replace(raw, m => $"{m.Groups[1].Value}{(m.Groups[2].Success ? m.Groups[2].Value : m.Groups[3].Value)}. ");
            if (line.StartsWith('|') && line.EndsWith('|'))
            {
                var cells = line[1..^1].Split('|').Select(c => c.Trim()).ToList();
                evidence ??= cells.FindIndex(c => c.Equals("evidence", StringComparison.OrdinalIgnoreCase)) is var i and >= 0 ? i : null;
                if (evidence is { } e && e < cells.Count)
                {
                    cells.RemoveAt(e);
                    line = "| " + string.Join(" | ", cells) + " |";
                }
            }
            else evidence = null;
            line = DashLabelRx().Replace(ParenLabelRx().Replace(line, ""), "");
            cleaned.Add(line.TrimEnd());
        }
        return string.Join("\n", cleaned);
    }
}
