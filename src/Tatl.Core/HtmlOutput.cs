using System.Security.Cryptography;

namespace Tatl.Core;

/// <summary>Names and hash rule for the HTML page made from output.md. The side request key is the hash of the markdown.</summary>
public static class HtmlOutput
{
    public const string Kind = "html";
    public const string Artifact = "output.html";
    /// <summary>Holds the <see cref="SourceHash"/> of the markdown the page was made from.</summary>
    public const string SourceArtifact = "output.html.source";

    public static string SourceHash(byte[] markdown) => Convert.ToHexString(SHA256.HashData(markdown)).ToLowerInvariant();
}
