using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace Tatl.Pipeline;

/// <summary>
/// An owner edit of one correction line. Revert restores the raw line. Otherwise After is the whole line text, with any speaker label.
/// Checked holds the heard texts of the possible errors that the owner handled on the line. Null in a file from before that.
/// Changed is the part of Checked that the owner answered with new words. Null in a file from before that.
/// CorrectionChanged is true when the owner typed new words for Claude's correction of the line.
/// </summary>
public sealed record CorrectionEdit(string? After, bool Revert, IReadOnlyList<string>? Checked = null,
    IReadOnlyList<string>? Changed = null, bool? CorrectionChanged = null);

public sealed record EditsFile(string RawSha256, IReadOnlyDictionary<int, CorrectionEdit> Edits);

/// <summary>
/// Line is 1-based. Edit is "edited", "reverted" or null. Changed says that the owner typed new words for the correction;
/// null when the edit of the line is from before that was stored.
/// </summary>
public sealed record CorrectionRow(int Line, string Before, string ClaudeAfter, string After, string? Edit, bool? Changed = false);

/// <summary>
/// A line named by a possible transcription error. Before is the raw text. After has the owner edit. Edit is "edited" or null, for the whole line.
/// State is "open", "kept" or "changed", for this possible error only.
/// </summary>
public sealed record DoubtLine(int Line, string Before, string After, string? Edit, string State);

public sealed record DoubtRow(string Heard, string Likely, IReadOnlyList<DoubtLine> Lines);

/// <summary>The one place that builds the corrected text: raw lines, then Claude's changes, then the owner edits.</summary>
public static class CorrectedText
{
    public const string EditsArtifact = "transcript.edits.json";

    public static string RawHash(string raw) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant();

    /// <summary>The edits that apply to this raw text: none when the hash differs (a new raw transcript).</summary>
    private static IReadOnlyDictionary<int, CorrectionEdit> Valid(string raw, EditsFile? edits) =>
        edits is { Edits: not null } && string.Equals(edits.RawSha256, RawHash(raw), StringComparison.OrdinalIgnoreCase)
            ? edits.Edits : new Dictionary<int, CorrectionEdit>();

    private static string Plain(string numbered) => TranscriptCorrection.Unnumber([numbered]);

    public static string Build(string raw, IReadOnlyList<CorrectionChange> changes, EditsFile? edits)
    {
        var lines = TranscriptCorrection.Number(raw).ToList();
        var valid = Valid(raw, edits);
        foreach (var c in changes)
        {
            if (c.Line < 1 || c.Line > lines.Count) continue;
            lines[c.Line - 1] = valid.TryGetValue(c.Line, out var e) ? Edited(c, e) : c.After;
        }
        // An owner edit on a line without a Claude change replaces the raw text. A revert there means nothing.
        var changed = changes.Select(c => c.Line).ToHashSet();
        foreach (var (line, e) in valid)
            if (line >= 1 && line <= lines.Count && !changed.Contains(line) && !e.Revert && e.After is { } after)
                lines[line - 1] = $"L{line:D4}: {after}";
        return TranscriptCorrection.Unnumber(lines, raw.Replace("\r\n", "\n").EndsWith('\n'));
    }

    private static string Edited(CorrectionChange c, CorrectionEdit e) =>
        e.Revert ? c.Before : e.After is { } after ? $"L{c.Line:D4}: {after}" : c.After;

    public static IReadOnlyList<CorrectionRow> Rows(string raw, IReadOnlyList<CorrectionChange> changes, EditsFile? edits)
    {
        var valid = Valid(raw, edits);
        return changes.Select(c =>
        {
            var has = valid.TryGetValue(c.Line, out var e);
            var edit = has && (e!.Revert || e.After is not null) ? e : null;
            return new CorrectionRow(c.Line, Plain(c.Before), Plain(c.After), Plain(edit is null ? c.After : Edited(c, edit)),
                edit is null ? null : edit.Revert ? "reverted" : "edited",
                has && e!.Changed is null ? null : has && e!.CorrectionChanged == true);
        }).ToList();
    }

    /// <summary>Doubts with their lines. A line outside the raw text is skipped. A revert gives no line text here.</summary>
    public static IReadOnlyList<DoubtRow> DoubtRows(string raw, IReadOnlyList<TranscriptDoubt> doubts, EditsFile? edits)
    {
        var valid = Valid(raw, edits);
        var lines = TranscriptCorrection.Number(raw).ToList();
        return doubts.Select(d => new DoubtRow(d.Heard, d.Likely, d.Lines.Where(l => l >= 1 && l <= lines.Count).Select(l =>
        {
            var edit = valid.GetValueOrDefault(l);
            var after = edit is { Revert: false } ? edit.After : null;
            var before = Plain(lines[l - 1]);
            return new DoubtLine(l, before, after ?? before, after is null ? null : "edited", State(d.Heard, edit, before, after));
        }).ToList())).ToList();
    }

    /// <summary>Without checks, a line with owner text is changed. With checks, only a checked heard text is done.</summary>
    private static string State(string heard, CorrectionEdit? edit, string before, string? after)
    {
        if (edit?.Checked is not { } checks) return after is null ? "open" : "changed";
        if (!checks.Contains(heard, StringComparer.OrdinalIgnoreCase)) return "open";
        var changed = edit.Changed?.Contains(heard, StringComparer.OrdinalIgnoreCase)
            ?? (after is not null && !StillStands(heard, before, after));
        return changed ? "changed" : "kept";
    }

    /// <summary>
    /// The edit of a line after a request with new words, checked texts or both. <paramref name="checks"/> is the new Checked list,
    /// <paramref name="answered"/> the texts of this request, <paramref name="current"/> the line text before it.
    /// </summary>
    public static CorrectionEdit Answer(CorrectionEdit? old, string? after, bool revert, bool putBack, IReadOnlyList<string>? answered,
        IReadOnlyList<string>? checks, string before, string current)
    {
        // Words only were checked on an edit from before Changed: what it changed still comes from its text.
        if (after is null && !revert && old is { After: not null, Changed: null }) return old with { Checked = checks };
        // An edit from before Changed gets the answers that its text shows.
        var changed = old is null ? []
            : old.Changed ?? (old.Checked ?? []).Where(h => old.After is not null && !StillStands(h, before, old.After)).ToList();
        if (after is null && !revert) return (old ?? new CorrectionEdit(null, false)) with { Checked = checks, Changed = changed };
        if (revert) return new CorrectionEdit(null, true, checks, []);
        if (after != current) changed = changed.Concat(answered ?? []).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (checks is not null) changed = changed.Where(h => checks.Contains(h, StringComparer.OrdinalIgnoreCase)).ToList();
        // New words that answer no possible error were typed for the correction, except when it was put back.
        bool? correction = putBack ? null : answered is null or { Count: 0 } ? true : old?.CorrectionChanged;
        return new CorrectionEdit(after, false, checks, changed, correction);
    }

    /// <summary>True when the owner text has the heard words as often as the raw line, and at least once. Case counts when the raw line has the same case.</summary>
    private static bool StillStands(string heard, string before, string after)
    {
        var word = $@"(?<!\w){Regex.Escape(heard)}(?!\w)";
        var options = Regex.IsMatch(before, word) ? RegexOptions.None : RegexOptions.IgnoreCase;
        return Regex.Count(after, word, options) >= Math.Max(1, Regex.Count(before, word, options));
    }
}
