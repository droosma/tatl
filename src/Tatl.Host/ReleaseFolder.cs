namespace Tatl.Host;

public static class ReleaseFolder
{
    public const string NoRelease = "dev";

    public static string VersionAt(string appDirectory)
    {
        var file = Path.Combine(Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(appDirectory))!, "VERSION");
        return File.Exists(file) ? File.ReadAllText(file).Trim() : NoRelease;
    }
}
