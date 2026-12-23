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

    // One rule for the question section: a heading of level 1 to 4 or a bold line, with an optional number and colon.
    private const string SectionHeading = @"[ \t]*(?:#{1,4}[ \t]*\*{0,2}|\*\*)[ \t]*(?:\d+[.)][ \t]*)?Clarification Questions[ \t]*:?[ \t]*(?:\*\*)?[ \t]*:?[ \t]*";

    // A marker may carry a heading sign, a list sign, a number or bold.
    private const string Marker = @"[ \t]*(?:#{1,6}[ \t]+)?(?:[-*+•][ \t]+)?(?:\d+[.)][ \t]*)?(?<open>\*\*|__)?[ \t]*(?:\d+[.)][ \t]*)?\[(?<kind>MATERIAL|TERM|IDENTITY)\]:?(?<close>\*\*|__)?:?[ \t]*(?:\d+[.)][ \t]*)?";

    [GeneratedRegex("^" + SectionHeading + "$", RegexOptions.IgnoreCase)]
    private static partial Regex SectionHeadingRx();

    // A heading, a bold line that is a title, or a rule. Each ends a question block. A marker line is checked first.
    [GeneratedRegex(@"^(?:[ \t]{0,3}#{1,6}[ \t]|\*\*(?![ \t]*(?:\d+[.)][ \t]*)?\[)(?!(?:Changes|Question|Why|Lines|Options)\b)[^*?\n]+\*\*:?[ \t]*$|[ \t]*(?:-{3,}|\*{3,})[ \t]*$)")]
    private static partial Regex BreakRx();

    [GeneratedRegex("^" + Marker)]
    private static partial Regex MarkerLineRx();

    [GeneratedRegex(@"^[ \t]*(?:[-*+•][ \t]+)?(?:\*\*|__)?(?<name>Changes|Question|Why|Lines|Options)(?:\*\*|__)?[ \t]*:(?:\*\*|__)?[ \t]*")]
    private static partial Regex FieldLineRx();

    [GeneratedRegex(@"^[ \t]*(?:[-*+•]|\d+[.)])[ \t]")]
    private static partial Regex ListItemRx();

    // A line that holds only line labels, also as a list item.
    [GeneratedRegex(@"^[ \t]*(?:(?:[-*+•]|\d+[.)])[ \t]+)?[\[(]?L\d{4}(?:[ \t]*[-–,][ \t]*L?\d{4})*[\])]?[ \t]*[,;.]?[ \t]*$")]
    private static partial Regex LabelLineRx();

    [GeneratedRegex(@"(?<=\S)(?<!^[ \t]*[-*+•])[ \t]+(?=(?:\*\*|__)?(?:Question|Why|Lines|Options)(?:\*\*|__)?[ \t]*:)", RegexOptions.Multiline)]
    private static partial Regex InlineFieldRx();

    [GeneratedRegex(@"\bL\d{4}(?:[ \t]*[-–,][ \t]*L?\d{4})*\b")]
    private static partial Regex BareLabelRx();

    [GeneratedRegex(@"[ \t]*(?<!\w)[(\[][ \t,;:–-]*[)\]]")]
    private static partial Regex EmptyBracketRx();

    [GeneratedRegex(@"\s+(?=[?.!,;](?:\s|$)|$)|(?<=\s)\s+")]
    private static partial Regex ExtraSpaceRx();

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

    [GeneratedRegex(@"(?:^|\n)##\s*Transcript Quality Review[ \t]*\n(.*?)(?=\n##\s|\n" + SectionHeading + @"(?:\n|\z)|\n" + Marker + @"|\z)", RegexOptions.Singleline | RegexOptions.IgnoreCase)]
    private static partial Regex QualityRx();

    [GeneratedRegex(@"^(Heard|Likely|Lines):[ \t]*(.*?)(?=^(?:Heard|Likely|Lines):|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex DoubtFieldRx();

    [GeneratedRegex(@"^\s*\d+[.)]\s*(.+?)(?=^\s*\d+[.)]\s|\z)", RegexOptions.Multiline | RegexOptions.Singleline)]
    private static partial Regex NumberedRx();

    [GeneratedRegex(@"^Options:.*(?:\n|\z)", RegexOptions.Multiline)]
    private static partial Regex OptionsLineRx();

    /// <summary>The lines from Start up to, not including, End.</summary>
    private readonly record struct Span(int Start, int End)
    {
        public bool Has(int line) => line >= Start && line < End;
    }

    /// <summary>Continued marks a further question under the marker of the block before it.</summary>
    private sealed record Block(Span Span, QuestionItem Item, bool Continued);

    private static List<Span> Sections(string[] lines)
    {
        var sections = new List<Span>();
        for (var i = 0; i < lines.Length; i++)
        {
            if (!SectionHeadingRx().IsMatch(lines[i])) continue;
            var level = Level(lines[i]);
            var end = i + 1;
            while (end < lines.Length && !Ends(lines[end], level)) end++;
            sections.Add(new Span(i, end));
        }
        return sections;

        // A subheading stays in the section. A "##" heading always ends it, also after a "#" section heading.
        static bool Ends(string line, int level) =>
            SectionHeadingRx().IsMatch(line)
            || (!MarkerLineRx().IsMatch(line) && BreakRx().IsMatch(line) && (level == 0 || Level(line) <= Math.Max(level, 2)));

        // The number of heading signs; 0 for a bold line or a rule.
        static int Level(string line) => line.TrimStart().TakeWhile(c => c == '#').Count();
    }

    /// <summary>Every marked question block, in or outside a section, in document order.</summary>
    private static List<Block> Blocks(string[] lines)
    {
        var blocks = new List<Block>();
        // The line of a second "Question:" group and the kind of the marker above it.
        var resume = -1;
        var resumeKind = "";
        for (var i = 0; i < lines.Length; i++)
        {
            var marker = MarkerLineRx().Match(lines[i]);
            var continued = i == resume;
            if (!marker.Success && !continued) continue;
            var kind = continued ? resumeKind : marker.Groups["kind"].Value.ToLowerInvariant();
            var body = new List<string>();
            var first = lines[i][marker.Length..];
            // "**[TERM] text**": drop the closing bold of the text.
            var open = marker.Groups["close"].Success ? "" : marker.Groups["open"].Value;
            if (first.Trim().Length > 0) body.Add(first);
            var end = i + 1;
            for (var j = i + 1; j < lines.Length && !StopsBlock(lines[j], body); j++)
            {
                var afterLines = LastField(body) == "Lines";
                if (string.IsNullOrWhiteSpace(lines[j]))
                {
                    // A blank line ends the block, unless a field or a line label follows or the marker still has no text.
                    var next = j + 1;
                    while (next < lines.Length && string.IsNullOrWhiteSpace(lines[next])) next++;
                    if (next == lines.Length || StopsBlock(lines[next], body)
                        || (body.Count > 0 && !IsField(lines[next]) && !(afterLines && LabelLineRx().IsMatch(lines[next])) && !FieldFollows(next, body))) break;
                    j = next - 1;
                    continue;
                }
                if (Name(lines[j]) is "Question" or "Changes" && Has(body, "Question") && Has(body, Name(lines[j])))
                {
                    (resume, resumeKind) = (j, kind);
                    break;
                }
                // Other text ends the block after a Lines value, and a list item ends it after any text.
                if (body.Count > 0 && !IsField(lines[j]) && !(afterLines && LabelLineRx().IsMatch(lines[j]))
                    && (afterLines || ListItemRx().IsMatch(lines[j])) && !FieldFollows(j, body)) break;
                body.Add(lines[j]);
                end = j + 1;
            }
            var split = InlineFieldRx().Replace(string.Join("\n", body), "\n").Split('\n');
            var text = string.Join("\n", split.Select(l => FieldLineRx().Replace(l, "${name}: ").TrimEnd())).Trim();
            if (open.Length > 0 && text.IndexOf(open, StringComparison.Ordinal) is var at and >= 0) text = text.Remove(at, open.Length).Trim();
            if (text.Length == 0) continue;
            blocks.Add(new Block(new Span(i, end), ParseItem(kind, text), continued));
            i = (resume >= end ? resume : end) - 1;
        }
        return blocks;

        // A question, reason or line field that the block still lacks comes before the next stop.
        bool FieldFollows(int from, List<string> body)
        {
            var have = body.Select(Name).ToHashSet();
            for (var k = from; k < lines.Length && !Stops(lines[k]); k++)
                if (Name(lines[k]) is "Question" or "Why" or "Lines" && !have.Contains(Name(lines[k]))) return true;
            return false;
        }

        static string Name(string line) => FieldLineRx().Match(line).Groups["name"].Value;

        static bool Has(List<string> body, string name) => body.Any(l => Name(l) == name);

        // The last field of the block so far, also an inline one.
        static string? LastField(List<string> body) =>
            body.SelectMany(l => InlineFieldRx().Replace(l, "\n").Split('\n')).Select(Name).LastOrDefault(n => n.Length > 0);

        // A bold line under a marker that has no text yet belongs to that question.
        static bool StopsBlock(string line, List<string> body) =>
            Stops(line) && !(body.Count == 0 && line.StartsWith("**") && line.Trim().Trim('*').Length > 0 && !SectionHeadingRx().IsMatch(line) && !MarkerLineRx().IsMatch(line));

        static bool Stops(string line) =>
            BreakRx().IsMatch(line) || SectionHeadingRx().IsMatch(line) || MarkerLineRx().IsMatch(line) || line.StartsWith('|');

        static bool IsField(string line) => FieldLineRx().IsMatch(line) || LegacyWhyRx().IsMatch(line);
    }

    /// <summary>The text without Options lines of question sections and blocks. A write-up line "Options:" elsewhere stays.</summary>
    public static string RemoveOptions(string text)
    {
        var lines = Lf(text).Split('\n');
        var spans = Sections(lines).Concat(Blocks(lines).Select(b => b.Span)).ToList();
        return string.Join("\n", lines.Where((line, i) =>
            !(spans.Any(s => s.Has(i)) && FieldLineRx().Match(line) is { Success: true } f && f.Groups["name"].Value == "Options")));
    }

    /// <summary>
    /// Writes each marked question as its question and reason: no marker, field names, Lines or line labels.
    /// Field lines that are left in a question section go too. All other text stays.
    /// </summary>
    public static string MakeQuestionsReadable(string output)
    {
        var lines = Lf(output).Split('\n');
        var sections = Sections(lines);
        var blocks = Blocks(lines).ToDictionary(b => b.Span.Start);
        var result = new List<string>();
        var number = 0;
        for (var i = 0; i < lines.Length; i++)
        {
            if (!blocks.ContainsKey(i) && (BreakRx().IsMatch(lines[i]) || SectionHeadingRx().IsMatch(lines[i]))) number = 0;
            if (blocks.TryGetValue(i, out var block))
            {
                var question = Readable(block.Item.Question);
                var why = Readable(block.Item.Why ?? "");
                result.Add($"{++number}. {(question.Length > 0 ? question : why)}");
                if (question.Length > 0 && why.Length > 0) result.Add($"   {why}");
                i = block.Span.End - 1;
                continue;
            }
            var field = FieldLineRx().Match(lines[i]);
            if (!field.Success || !sections.Any(s => s.Has(i))) result.Add(lines[i]);
            else if (field.Groups["name"].Value is "Question" or "Why") result.Add(Readable(lines[i][field.Length..]));
        }
        return string.Join("\n", result);
    }

    private static string Readable(string text)
    {
        var kept = text.Split('\n')
            .Select(l => FieldLineRx().Match(l) is { Success: true } f
                ? f.Groups["name"].Value is "Question" or "Why" ? l[f.Length..] : ""
                : l);
        text = DashLabelRx().Replace(QuotedLabelRx().Replace(ParenLabelRx().Replace(string.Join(" ", kept).Trim(), ""), ""), "");
        text = EmptyBracketRx().Replace(BareLabelRx().Replace(text, ""), "");
        return ExtraSpaceRx().Replace(text, "").Trim();
    }

    private static IReadOnlyList<string> ParseOptions(string? value) =>
        (value ?? "").Split('|').Select(o => o.Trim()).Where(o => o.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Take(3).ToList();

    private static string Lf(string s) => s.Replace("\r\n", "\n");

    public static IReadOnlyList<string> ExtractQuestions(string output) =>
        ExtractQuestionItems(output).Select(q => q.Raw).ToList();

    public static IReadOnlyList<QuestionItem> ExtractQuestionItems(string output) =>
        Blocks(Lf(output).Split('\n')).Select(b => b.Item).ToList();

    private static QuestionItem ParseItem(string kind, string rawWithOptions)
    {
        var raw = OptionsLineRx().Replace(Lf(rawWithOptions), "").Trim();
        var fields = FieldRx().Matches(raw).GroupBy(f => f.Groups[1].Value).ToDictionary(g => g.Key, g => g.First().Groups[2].Value.Trim());
        var named = fields.TryGetValue("Question", out var question) && question.Length > 0;
        // Free text with fields after it: the text before the first field is the question.
        if (!named && FieldRx().Match(raw) is { Success: true, Index: > 0 } first)
            question = raw[..first.Index].Trim();
        if (string.IsNullOrEmpty(question))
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
        var lines = LineNumbers(fields.GetValueOrDefault("Lines") ?? (named ? question : raw));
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

    public static string RemoveQuestionsSection(string output)
    {
        var lines = Lf(output).Split('\n');
        var sections = Sections(lines);
        return string.Join("\n", lines.Where((_, i) => !sections.Any(s => s.Has(i)))).TrimEnd();
    }

    /// <summary>Removes the question items that <paramref name="drop"/> accepts. A section goes when it loses its last item.</summary>
    public static string RemoveQuestions(string output, Func<QuestionItem, bool> drop)
    {
        var lines = Lf(output).Split('\n');
        var blocks = Blocks(lines);
        var dropped = blocks.Where(b => drop(b.Item)).ToList();
        if (dropped.Count == 0) return output;
        var spans = dropped.Select(b => b.Span).ToList();
        // A further question that stays gets its own marker: the one above it can go.
        var markers = blocks.Except(dropped).Where(b => b.Continued).ToDictionary(b => b.Span.Start, b => $"[{b.Item.Kind.ToUpperInvariant()}]");
        spans.AddRange(Sections(lines).Where(s =>
            dropped.Any(b => s.Has(b.Span.Start)) && blocks.Except(dropped).All(b => !s.Has(b.Span.Start))));
        var kept = lines.Select((line, i) => markers.TryGetValue(i, out var marker) ? $"{marker}\n{line}" : line);
        return string.Join("\n", kept.Where((_, i) => !spans.Any(s => s.Has(i)))).TrimEnd();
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
