using System.Globalization;
using System.Text;

namespace Tatl.Core;

/// <summary>One recording as a note for the Obsidian inbox: properties (YAML), then the text of the recording.</summary>
public static class InboxNote
{
    private const int MaxNameLength = 200;
    private const string Extension = ".md";

    /// <summary>The name of the download, made safe for OneDrive and Obsidian: at most 200 characters, no "_vti_" and none of # ^ [ ] |.</summary>
    public static string Name(Recording r, string? type)
    {
        var stem = OutputFileName.Of(r, type, "").Replace("_vti_", "-vti-", StringComparison.OrdinalIgnoreCase);
        stem = string.Concat(stem.Select(c => c is '#' or '^' or '[' or ']' ? '-' : c));
        var length = MaxNameLength - Extension.Length;
        if (stem.Length > length)
        {
            if (char.IsHighSurrogate(stem[length - 1])) length--;
            stem = stem[..length].TrimEnd(' ', '.');
        }

        return stem + Extension;
    }

    /// <summary>UTF-8 without a mark. <paramref name="text"/> follows the properties without a change.</summary>
    public static byte[] Build(Recording r, string? type, string text, Uri source)
    {
        var note = new StringBuilder("---\n");
        void Property(string key, string value) => note.Append(key).Append(": ").Append(value).Append('\n');
        void List(string key, IEnumerable<string> values)
        {
            var quoted = values.Select(Quote).ToList();
            if (quoted.Count > 0) Property(key, $"[{string.Join(", ", quoted)}]");
        }

        Property("title", Quote(r.Title));
        Property("date", (r.RecordedAt ?? r.UploadedAt).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
        if (!string.IsNullOrWhiteSpace(type)) Property("type", Quote(type));
        List("people", r.Attendees);
        List("tags", r.Tags.Select(Tag).Where(t => t.Length > 0).Distinct(StringComparer.Ordinal));
        Property("source", Quote(source.AbsoluteUri));
        Property("tatl_id", Quote(r.Id.ToString()));
        note.Append("---\n").Append(text);
        return Encoding.UTF8.GetBytes(note.ToString());
    }

    /// <summary>The tag as Obsidian accepts it, or empty when nothing of it remains.</summary>
    private static string Tag(string value)
    {
        var tag = new StringBuilder();
        var inLetter = false;
        var numbersOnly = true;
        foreach (var rune in value.EnumerateRunes())
        {
            var mark = inLetter && Rune.GetUnicodeCategory(rune) is UnicodeCategory.NonSpacingMark or UnicodeCategory.SpacingCombiningMark;
            inLetter = mark || Rune.IsLetter(rune);
            if (inLetter || Rune.IsNumber(rune) || rune.Value is '_' or '/')
            {
                tag.Append(rune.ToString());
                numbersOnly &= Rune.IsNumber(rune);
            }
            else if (tag.Length > 0 && tag[^1] != '-') tag.Append('-');
        }

        var result = tag.ToString().TrimEnd('-');
        if (result.Length == 0) return "";
        return numbersOnly && !result.Contains('-') ? "_" + result : result;
    }

    /// <summary>A YAML double-quoted scalar on one line. A lone surrogate becomes U+FFFD.</summary>
    private static string Quote(string value)
    {
        var quoted = new StringBuilder("\"");
        foreach (var rune in value.EnumerateRunes())
        {
            var c = rune.Value;
            if (c is '"' or '\\') quoted.Append('\\').Append((char)c);
            else if (c is < 0x20 or >= 0x7F and <= 0x9F or 0x2028 or 0x2029 or 0xFEFF or 0xFFFE or 0xFFFF)
                quoted.Append("\\u").Append(c.ToString("X4", CultureInfo.InvariantCulture));
            else quoted.Append(rune.ToString());
        }

        return quoted.Append('"').ToString();
    }
}
