using Tatl.Core.Pipeline;

namespace Tatl.Host.Tests;

/// <summary>Every failure code must have task page text and a README row, or the page shows "unknown reason".</summary>
public class ReasonCodeConsistencyTests
{
    private static string Read(string relative)
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "Tatl.slnx"))) dir = dir.Parent;
        return File.ReadAllText(Path.Combine(dir!.FullName, relative));
    }

    public static IEnumerable<object[]> Codes() => Enum.GetValues<FailureCode>().Select(c => new object[] { c.ToReason() });

    [Theory]
    [MemberData(nameof(Codes))]
    public void Reason_has_task_page_text_and_a_readme_row(string reason)
    {
        Assert.Matches("(^|\\s)'?" + reason + "'?: \\{", Read("web/lib/status.js"));
        Assert.Contains($"| `{reason}` |", Read("README.md"));
    }
}
