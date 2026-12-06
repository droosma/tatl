namespace Tatl.Core;

/// <summary>Artifact file names. One rule for the stored original, used by the upload and the convert step.</summary>
public static class ArtifactNames
{
    public const string Wav = "audio.wav";

    /// <summary>"original" plus a short alphanumeric lower-case extension from the client file name, or none.</summary>
    public static string Original(string fileName) =>
        "original" + (Path.GetExtension(fileName) is { Length: > 1 and <= 10 } ext && ext.Skip(1).All(char.IsAsciiLetterOrDigit) ? ext.ToLowerInvariant() : "");

    /// <summary>Part 1 is the first upload and keeps <see cref="Original"/>. Part N is <c>original.N.ext</c>.</summary>
    public static string Part(int number, string fileName) =>
        number == 1 ? Original(fileName) : Original(fileName).Insert("original".Length, "." + number);
}
