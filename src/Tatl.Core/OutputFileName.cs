using System.Globalization;

namespace Tatl.Core;

public static class OutputFileName
{
    /// <summary>"2026-12-05 - Weekly sync - Meeting.md". Invalid file name characters become '-'. Empty title -> "Recording".</summary>
    public static string Of(Recording recording, string? typeName, string extension = ".md")
    {
        var date = (recording.RecordedAt ?? recording.UploadedAt).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var invalid = Path.GetInvalidFileNameChars().Concat("/\\:*?\"<>|").ToHashSet();
        string Clean(string s) => new string(s.Trim().Select(c => invalid.Contains(c) || char.IsControl(c) ? '-' : c).ToArray());
        var title = Clean(recording.Title ?? "");
        var parts = new List<string> { date, title.Length == 0 ? "Recording" : title };
        if (Clean(typeName ?? "") is { Length: > 0 } type) parts.Add(type);
        return string.Join(" - ", parts) + extension;
    }
}
