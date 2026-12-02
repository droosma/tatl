using System.Globalization;
using System.Text.RegularExpressions;

namespace Tatl.Core;

public sealed record ParsedFileName(DateTimeOffset? RecordedAt, string Title);

public static partial class RecordingFileName
{
    [GeneratedRegex(@"^(?<title>.*?)\s*(?<stamp>\d{6}_\d{6})$")]
    private static partial Regex TitledStamp();

    [GeneratedRegex(@"^(?<d>\d{1,2}) (?<m>[A-Za-z]{3}) at (?<t>\d{2}-\d{2})$")]
    private static partial Regex DayMonthAt();

    // reference: supplies the year for patterns without one; zone: the owner's time zone.
    public static ParsedFileName Parse(string fileName, DateTimeOffset reference, TimeZoneInfo zone)
    {
        var name = Path.GetFileNameWithoutExtension(fileName);

        var m = TitledStamp().Match(name);
        if (m.Success && m.Groups["title"].Value.Length > 0
            && TryParse(m.Groups["stamp"].Value, "yyMMdd_HHmmss", zone, out var at))
            return new ParsedFileName(at, m.Groups["title"].Value);

        m = DayMonthAt().Match(name);
        if (m.Success)
        {
            var text = $"{m.Groups["d"].Value} {m.Groups["m"].Value} {m.Groups["t"].Value}";
            var year = TimeZoneInfo.ConvertTime(reference, zone).Year;
            if (TryParse($"{year} {text}", "yyyy d MMM HH-mm", zone, out at))
            {
                if (at > reference && TryParse($"{year - 1} {text}", "yyyy d MMM HH-mm", zone, out var prev))
                    at = prev;
                return new ParsedFileName(at, name);
            }
        }

        return new ParsedFileName(null, name);
    }

    private static bool TryParse(string text, string format, TimeZoneInfo zone, out DateTimeOffset result)
    {
        result = default;
        if (!DateTime.TryParseExact(text, format, CultureInfo.InvariantCulture, DateTimeStyles.None, out var local))
            return false;
        // An ambiguous local time (DST fall-back) takes the earlier instant, the larger offset.
        var offset = zone.IsAmbiguousTime(local)
            ? zone.GetAmbiguousTimeOffsets(local).Max()
            : zone.GetUtcOffset(local);
        result = new DateTimeOffset(local, offset);
        return true;
    }
}
