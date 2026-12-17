namespace Tatl.Host.Tests;

public class OutputMarkdownTests
{
    [Fact]
    public void Renders_headings_from_h3_lists_table_tasks_and_bold()
    {
        var html = OutputMarkdown.Render("# A\n## B\n\n- one\n  - two\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n**bold**");
        Assert.Contains("<h3>A</h3>", html);
        Assert.Contains("<h4>B</h4>", html);
        Assert.Contains("<ul>\n<li>one\n<ul>", html);
        Assert.Contains("<table>", html);
        Assert.Contains("<td>1</td>", html);
        Assert.Contains("type=\"checkbox\"", html);
        Assert.Contains("<strong>bold</strong>", html);
    }

    [Fact]
    public void Heading_levels_stop_at_h6() => Assert.Contains("<h6>deep</h6>", OutputMarkdown.Render("###### deep"));

    [Theory]
    [InlineData("<script>alert(1)</script>")]
    [InlineData("<img src=x onerror=alert(1)>")]
    [InlineData("[a](javascript:alert(1))")]
    [InlineData("[a](JaVaScRiPt:alert(1))")]
    [InlineData("[a](java&#115;cript:alert(1))")]
    [InlineData("[a](&#x6A;avascript:alert(1))")]
    [InlineData("[a](data:text/html,<script>alert(1)</script>)")]
    [InlineData("[a](vbscript:x)")]
    [InlineData("<javascript:alert(1)>")]
    [InlineData("| a |\n|---|\n| <img src=x onerror=alert(1)> |")]
    [InlineData("![pic](https://evil.example/x.png)")]
    [InlineData("<a href=\"javascript:alert(1)\">x</a>")]
    public void Hostile_text_gives_no_active_html(string markdown)
    {
        var html = OutputMarkdown.Render(markdown);
        Assert.DoesNotContain("<script", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("<img", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("href=\"javascript", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("href=\"data", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("href=\"vbscript", html, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("<a ", html, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Image_shows_its_alt_text() => Assert.Contains("pic", OutputMarkdown.Render("![pic](https://evil.example/x.png)"));

    [Fact]
    public void Allowed_links_open_in_a_new_tab_without_opener()
    {
        var html = OutputMarkdown.Render("[a](https://x.example) [b](HTTP://y.example) [c](mailto:me@x.example)");
        Assert.Equal(3, html.Split("target=\"_blank\"").Length - 1);
        Assert.Equal(3, html.Split("rel=\"noopener noreferrer\"").Length - 1);
    }
}
