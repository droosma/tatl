using System.Security.Cryptography;
using System.Text;

namespace Tatl.Host;

public static class PwaVersion
{
    private const string Placeholder = "__TATL_VERSION__";

    /// <summary>First 12 hex chars of SHA-256 over the sorted relative paths and bytes of every file in <paramref name="webDir"/>.</summary>
    public static string Compute(string webDir)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var root = Path.GetFullPath(webDir);
        // Skip node_modules: dev dependencies are not served and would change the stamp.
        var files = Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories)
            .Select(f => Path.GetRelativePath(root, f).Replace('\\', '/'))
            .Where(f => !f.StartsWith("node_modules/", StringComparison.Ordinal))
            .Order(StringComparer.Ordinal);
        foreach (var file in files)
        {
            hash.AppendData(Encoding.UTF8.GetBytes(file + "\n"));
            hash.AppendData(File.ReadAllBytes(Path.Combine(root, file)));
        }

        return Convert.ToHexStringLower(hash.GetHashAndReset())[..12];
    }

    /// <summary>Serves /sw.js with the version stamp in place of the placeholder, never cached.</summary>
    public static void MapServiceWorker(this WebApplication app, string webDir)
    {
        var version = Compute(webDir);
        var path = Path.Combine(webDir, "sw.js");
        app.MapGet("/sw.js", (HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-cache";
            return Results.Text(File.ReadAllText(path).Replace(Placeholder, version), "text/javascript");
        });
    }
}
