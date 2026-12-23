using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Tatl.Core.Pipeline;

namespace Tatl.Pipeline;

/// <summary>The pure parts of the html side request.</summary>
public static partial class HtmlOutput
{
    public const string Kind = "html";
    public const string Artifact = "output.html";
    public const string SourceArtifact = "output.html.source"; // SHA-256 hex of the prompt and the output text it was made from
    public const string Csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

    private static readonly string CspMeta = $"<meta http-equiv=\"Content-Security-Policy\" content=\"{Csp}\">";

    [GeneratedRegex(@"<html[\s>]", RegexOptions.IgnoreCase)] private static partial Regex HtmlOpen();
    [GeneratedRegex(@"<head(\s[^>]*)?>", RegexOptions.IgnoreCase)] private static partial Regex HeadOpen();
    [GeneratedRegex(@"<html(\s[^>]*)?>", RegexOptions.IgnoreCase)] private static partial Regex HtmlTag();

    /// <summary>Strips a code fence, checks for one &lt;html&gt;...&lt;/html&gt; document, inserts the CSP meta as the first child of &lt;head&gt;.</summary>
    public static string Prepare(string reply)
    {
        var open = HtmlOpen().Match(reply);
        var end = reply.LastIndexOf("</html>", StringComparison.OrdinalIgnoreCase);
        if (!open.Success || end < open.Index) throw new PipelineFailure(FailureCode.ClaudeFailed, "The reply has no HTML document.");
        var start = open.Index;
        // Keep a doctype that comes right before <html>.
        var doctype = reply.LastIndexOf("<!doctype", start, StringComparison.OrdinalIgnoreCase);
        if (doctype >= 0 && string.IsNullOrWhiteSpace(reply[doctype..start].Split('>', 2)[1])) start = doctype;
        var html = reply[start..(end + "</html>".Length)];

        if (HeadOpen().Match(html) is { Success: true } head) return html.Insert(head.Index + head.Length, CspMeta);
        var tag = HtmlTag().Match(html);
        return html.Insert(tag.Index + tag.Length, $"<head>{CspMeta}</head>");
    }

    /// <summary>A new prompt makes earlier pages outdated, so the owner can make them again.</summary>
    public static string SourceHash(byte[] outputMd) =>
        Convert.ToHexString(SHA256.HashData([.. System.Text.Encoding.UTF8.GetBytes(OutputPrompts.Html), 0, .. outputMd])).ToLowerInvariant();
}
