using System.Text.RegularExpressions;

namespace Tatl.Pipeline;

public sealed record ContextLine(int Line, string Text);

/// <summary>One clarification question. Raw is the whole item text, as the answers and finalize steps use it.</summary>
public sealed record QuestionItem(string Kind, string? Changes, string Question, string? Why, IReadOnlyList<int> Lines, string Raw, IReadOnlyList<string> Options);

/// <summary>One possible transcription error. Likely is empty for legacy list items.</summary>
public sealed record TranscriptDoubt(string Heard, string Likely, IReadOnlyList<int> Lines);

/// <summary>Pure output text rules ported from the CLI. No I/O and no model call.</summary>
public static partial class OutputText
{
    public const int ExtractionChunkChars = 30_000;
    public const int ChunkOverlapLines = 8;

    private const string Marker = @"(?:\d+\.\s*)?\[(?:MATERIAL|TERM|IDENTITY)\]\s*(?:\d+\.\s*)?";

    [GeneratedRegex(@"(?:^|\n)(?:##?\s*\*{0,2}|\*{2})Clarification Questions\*{0,2}\s*\n(.*?)(?=\n##?\s|\n\*{2}[A-Z]|\z)",
        RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex SectionRx();

    [GeneratedRegex(@"^(?:\d+\.\s*)?\[(?<kind>MATERIAL|TERM|IDENTITY)\]\s*(?:\d+\.\s*)?(?<text>.+?)(?=^" + Marker + @"|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex ItemRx();

    [GeneratedRegex(@"(?:^|\n)##\s*Clarification Questions\s*\n.*?(?=\n##\s|\z)", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex RemoveSectionRx();

    [GeneratedRegex(@"^(Changes|Question|Why|Lines|Options):[ \t]*(.*?)(?=^(?:Changes|Question|Why|Lines|Options):|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex FieldRx();

    private static readonly HashSet<string> ChangeValues = ["decision", "action", "owner", "deadline", "dependency", "risk"];

    [GeneratedRegex(@"\bL(\d+)\b")] private static partial Regex LineRefRx();

    [GeneratedRegex(@"^(\s*)(?:\[(?:MATERIAL|TERM|IDENTITY)\]\s*(\d+)\.|(\d+)\.\s*\[(?:MATERIAL|TERM|IDENTITY)\])\s*")]
    private static partial Regex MarkerRx();

    [GeneratedRegex(@"\s*\(L\d{4}(?:[-–]L?\d{4})?(?:,\s*L\d{4}(?:[-–]L?\d{4})?)*\)")] private static partial Regex ParenLabelRx();
    [GeneratedRegex(@"\s*[—-]\s*L\d{4}(?:[-–]L?\d{4})?(?:,\s*L\d{4}(?:[-–]L?\d{4})?)*\s*$")] private static partial Regex DashLabelRx();

    [GeneratedRegex(@"^\[(?<kind>TERM|IDENTITY|MATERIAL)\]\s*")] private static partial Regex SecondMarkerRx();
    [GeneratedRegex(@"\s*\(L\d{4}[^()]*\)")] private static partial Regex QuotedLabelRx();

    [GeneratedRegex(@"\*{0,2}Why this matters\*{0,2}\s*:\s*", RegexOptions.IgnoreCase)]
    private static partial Regex LegacyWhyRx();

    [GeneratedRegex(@"(?:^|\n)##\s*Transcript Quality Review[ \t]*\n(.*?)(?=\n##\s|\z)", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex QualityRx();

    [GeneratedRegex(@"^(Heard|Likely|Lines):[ \t]*(.*?)(?=^(?:Heard|Likely|Lines):|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex DoubtFieldRx();

    [GeneratedRegex(@"^\s*\d+[.)]\s*(.+?)(?=^\s*\d+[.)]\s|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex NumberedRx();

    [GeneratedRegex(@"^Options:.*(?:\n|\z)", RegexOptions.Multiline)]
    private static partial Regex OptionsLineRx();

    /// <summary>The text without Options lines inside the Clarification Questions section. A write-up line "Options:" elsewhere stays.</summary>
    public static string RemoveOptions(string text)
    {
        text = Lf(text);
        var body = SectionRx().Match(text).Groups[1];
        return body.Success ? text[..body.Index] + OptionsLineRx().Replace(body.Value, "") + text[(body.Index + body.Length)..] : text;
    }

    private static IReadOnlyList<string> ParseOptions(string? value) =>
        (value ?? "").Split('|').Select(o => o.Trim()).Where(o => o.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Take(3).ToList();

    private static string Lf(string s) => s.Replace("\r\n", "\n");

    public static IReadOnlyList<string> ExtractQuestions(string output) =>
        ExtractQuestionItems(output).Select(q => q.Raw).ToList();

    public static IReadOnlyList<QuestionItem> ExtractQuestionItems(string output)
    {
        var match = SectionRx().Match(Lf(output));
        if (!match.Success) return [];
        var section = match.Groups[1].Value.Trim();
        if (section.Length == 0 || section.Contains("no clarification", StringComparison.OrdinalIgnoreCase)) return [];
        return ItemRx().Matches(section).Select(m => ParseItem(m.Groups["kind"].Value.ToLowerInvariant(), m.Groups["text"].Value.Trim())).ToList();
    }

    private static QuestionItem ParseItem(string kind, string rawWithOptions)
    {
        var raw = OptionsLineRx().Replace(Lf(rawWithOptions), "").Trim();
        var fields = FieldRx().Matches(raw).GroupBy(f => f.Groups[1].Value).ToDictionary(g => g.Key, g => g.First().Groups[2].Value.Trim());
        if (!fields.TryGetValue("Question", out var question) || question.Length == 0)
        {
            var legacy = LegacyWhyRx().Match(raw);
            if (legacy.Success)
            {
                var head = raw[..legacy.Index].TrimStart();
                var second = SecondMarkerRx().Match(head);
                if (second.Success)
                {
                    if (!second.Groups["kind"].Value.Equals("MATERIAL", StringComparison.Ordinal)) kind = second.Groups["kind"].Value.ToLowerInvariant();
                    head = head[second.Length..];
                }
                var legacyQuestion = DashLabelRx().Replace(QuotedLabelRx().Replace(ParenLabelRx().Replace(head, ""), ""), "").Trim();
                var legacyWhy = raw[(legacy.Index + legacy.Length)..].Trim();
                if (legacyQuestion.Length > 0)
                    return new QuestionItem(kind, null, legacyQuestion, legacyWhy.Length == 0 ? null : legacyWhy, LineNumbers(raw), raw, []);
            }
            return new QuestionItem(kind, null, raw, null, LineNumbers(raw), raw, []);
        }
        var changes = fields.GetValueOrDefault("Changes")?.ToLowerInvariant();
        var why = fields.GetValueOrDefault("Why");
        var options = FieldRx().Matches(rawWithOptions).FirstOrDefault(f => f.Groups[1].Value == "Options")?.Groups[2].Value;
        var lines = LineNumbers(fields.GetValueOrDefault("Lines") ?? question);
        return new QuestionItem(kind, changes is not null && ChangeValues.Contains(changes) ? changes : null, question,
            string.IsNullOrEmpty(why) ? null : why, lines, raw, ParseOptions(options));
    }

    private static IReadOnlyList<int> LineNumbers(string text) =>
        LineRefRx().Matches(text).Select(m => int.Parse(m.Groups[1].Value)).Distinct().ToList();

    public static IReadOnlyList<TranscriptDoubt> ExtractDoubts(string draft)
    {
        var match = QualityRx().Match(Lf(draft));
        if (!match.Success) return [];
        var section = match.Groups[1].Value.Trim();
        if (DoubtFieldRx().IsMatch(section))
        {
            var doubts = new List<TranscriptDoubt>();
            Dictionary<string, string>? block = null;
            foreach (var f in DoubtFieldRx().Matches(section))
            {
                var m = (Match)f;
                var key = m.Groups[1].Value;
                if (key == "Heard") { Flush(); block = []; }
                if (block is not null) block[key] = m.Groups[2].Value.Trim();
            }
            Flush();
            return doubts;

            void Flush()
            {
                if (block is null || block.GetValueOrDefault("Heard", "").Length == 0) return;
                // Junk Lines value gives no line numbers; the doubt stays.
                var lines = LineNumbers(block.GetValueOrDefault("Lines", "")).Take(3).ToList();
                doubts.Add(new TranscriptDoubt(block["Heard"], block.GetValueOrDefault("Likely", ""), lines));
            }
        }
        return NumberedRx().Matches(section).Select(m => new TranscriptDoubt(m.Groups[1].Value.Trim(), "", [])).ToList();
    }

    public static string RemoveQualitySection(string summary) =>
        QualityRx().Replace(Lf(summary), "").TrimEnd();

    public static string RemoveQuestionsSection(string output) =>
        RemoveSectionRx().Replace(Lf(output), "").TrimEnd();

    /// <summary>Removes the question items that <paramref name="drop"/> accepts. The section goes when no item is left.</summary>
    public static string RemoveQuestions(string output, Func<QuestionItem, bool> drop)
    {
        var text = Lf(output);
        var match = SectionRx().Match(text);
        if (!match.Success) return output;
        var body = match.Groups[1];
        var items = ItemRx().Matches(body.Value.Trim()).Select(m => (m.Value, drop(ParseItem(m.Groups["kind"].Value.ToLowerInvariant(), m.Groups["text"].Value.Trim())))).ToList();
        if (!items.Any(i => i.Item2)) return output;
        if (items.All(i => i.Item2)) return RemoveQuestionsSection(text);
        return text[..body.Index] + "\n" + string.Concat(items.Where(i => !i.Item2).Select(i => i.Value)) + text[(body.Index + body.Length)..];
    }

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

    public static string RemoveCoordinates(string output)
    {
        var cleaned = new List<string>();
        int? evidence = null;
        var text = Lf(output);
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
