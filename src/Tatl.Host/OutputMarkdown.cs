using Markdig;
using Markdig.Renderers.Html;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;

namespace Tatl.Host;

/// <summary>Markdown to an HTML fragment for the reading pane. The text comes from a model and from speech: it is hostile.</summary>
internal static class OutputMarkdown
{
    private static readonly MarkdownPipeline Pipeline = new MarkdownPipelineBuilder().DisableHtml().UsePipeTables().UseTaskLists().Build();

    private static readonly string[] AllowedSchemes = ["http://", "https://", "mailto:"];

    public static string Render(string markdown)
    {
        var document = Markdown.Parse(markdown, Pipeline);
        foreach (var heading in document.Descendants<HeadingBlock>()) heading.Level = Math.Min(6, heading.Level + 2); // the page has the h1, the pane title is the h2
        foreach (var link in document.Descendants<LinkInline>().ToList())
        {
            if (!link.IsImage && Allowed(link.Url))
            {
                var attributes = link.GetAttributes();
                attributes.AddPropertyIfNotExist("target", "_blank");
                attributes.AddPropertyIfNotExist("rel", "noopener noreferrer");
                continue;
            }
            // An image or a link with another scheme shows as its text. No request leaves the page.
            foreach (var child in link.ToList()) { child.Remove(); link.InsertBefore(child); }
            link.Remove();
        }
        foreach (var auto in document.Descendants<AutolinkInline>().ToList())
        {
            if (Allowed(auto.Url)) { auto.GetAttributes().AddPropertyIfNotExist("target", "_blank"); auto.GetAttributes().AddPropertyIfNotExist("rel", "noopener noreferrer"); continue; }
            auto.ReplaceBy(new LiteralInline(auto.Url));
        }
        return Markdown.ToHtml(document, Pipeline);
    }

    private static bool Allowed(string? url) =>
        url is not null && AllowedSchemes.Any(s => url.StartsWith(s, StringComparison.OrdinalIgnoreCase));
}
