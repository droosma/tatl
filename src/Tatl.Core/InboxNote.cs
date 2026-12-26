using System.Globalization;
using System.Text;

namespace Tatl.Core;

/// <summary>One recording as a note for the Obsidian inbox: properties (YAML), then the text of the recording.</summary>
public static class InboxNote
{
    private const int MaxNameLength = 200;
    private const string Extension = ".md";

    /// <summary>The name of the download, made safe for OneDrive: at most 200 characters and no "_vti_".</summary>
    public static string Name(Recording r, string? type)
    {
        var stem = OutputFileName.Of(r, type, "").Replace("_vti_", "-vti-", StringComparison.OrdinalIgnoreCase);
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
        List("tags", r.Tags.Select(t => string.Concat(t.Select(c => char.IsWhiteSpace(c) ? '-' : c))));
        Property("source", Quote(source.AbsoluteUri));
        Property("tatl_id", Quote(r.Id.ToString()));
        note.Append("---\n").Append(text);
        return Encoding.UTF8.GetBytes(note.ToString());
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
