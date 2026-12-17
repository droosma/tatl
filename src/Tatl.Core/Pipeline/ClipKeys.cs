namespace Tatl.Core.Pipeline;

/// <summary>Names for the audio clip side request. The key is "purpose:line".</summary>
public static class ClipKeys
{
    public const string Kind = "clip";
    public const string CorrectionsPrefix = "clip.corrections.";
    public const string SpeakersPrefix = "clip.speakers.";
    public const string TranscriptPrefix = "clip.transcript.";
    public const int TranscriptKeep = 50;
    public static readonly string[] Purposes = ["speakers", "corrections", "transcript"];

    public static string Key(string purpose, int line) => $"{purpose}:{line}";
    public static string Artifact(string purpose, int line) => $"clip.{purpose}.{line}.wav";

    public static bool TryParse(string key, out string purpose, out int line)
    {
        purpose = "";
        line = 0;
        var parts = key.Split(':');
        if (parts.Length != 2 || Array.IndexOf(Purposes, parts[0]) < 0
            || !int.TryParse(parts[1], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out line) || line < 1)
            return false;
        purpose = parts[0];
        return true;
    }
}
