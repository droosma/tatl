using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public sealed class SummaryTextTests
{
    [Fact]
    public void Split_keeps_overlap_and_line_labels()
    {
        var numbered = TranscriptCorrection.Number("first line\nsecond line\nthird line\nfourth line");
        var chunks = TranscriptCorrection.Split(numbered, 40, 1);
        Assert.True(chunks.Count > 1);
        Assert.Contains("L0001: first line", chunks[0]);
        Assert.Contains("L0002: second line", chunks[0]);
        Assert.Contains("L0002: second line", chunks[1]);
        Assert.Contains("L0004: fourth line", chunks[^1]);
    }

    [Fact]
    public void Split_without_overlap_does_not_repeat_lines()
    {
        var numbered = TranscriptCorrection.Number("first line\nsecond line\nthird line\nfourth line");
        var chunks = TranscriptCorrection.Split(numbered, 40);
        Assert.Equal(numbered, chunks.SelectMany(c => c).ToList());
        Assert.Equal(chunks.Select(c => c.ToList()), TranscriptCorrection.Split(numbered, 40, 0).Select(c => c.ToList()));
    }

    [Fact]
    public void Only_material_questions_are_returned()
    {
        const string summary = """
            ## Clarification Questions

            1. What does a garbled phrase mean (L0002)?
            2. [MATERIAL] Was the migration approved or proposed? **Why this matters**: it changes the decision status.
            """;
        Assert.Equal(["Was the migration approved or proposed? **Why this matters**: it changes the decision status."],
            SummaryText.ExtractQuestions(summary));
    }

    [Fact]
    public void All_supported_markers_are_returned()
    {
        const string summary = """
            ## Clarification Questions

            [MATERIAL] 1. What were Bas's other concerns?
            [TERM] 2. Is the company name FettyMart or Vertimart?
            [IDENTITY] 3. Are Kees and Koos the same person?
            """;
        Assert.Equal(["What were Bas's other concerns?", "Is the company name FettyMart or Vertimart?", "Are Kees and Koos the same person?"],
            SummaryText.ExtractQuestions(summary));
    }

    [Fact]
    public void Missing_or_empty_section_gives_no_questions()
    {
        Assert.Empty(SummaryText.ExtractQuestions("# Summary\n\nText."));
        Assert.Empty(SummaryText.ExtractQuestions("## Clarification Questions\n\nNo clarification needed.\n"));
    }

    [Fact]
    public void Unaskable_section_is_removed()
    {
        const string summary = """
            # Summary

            ## Clarification Questions

            1. Unmarked question that the CLI will not ask.

            ## Transcript Quality Review

            1. Garbled phrase.
            """;
        var cleaned = SummaryText.RemoveQuestionsSection(summary);
        Assert.DoesNotContain("Clarification Questions", cleaned);
        Assert.DoesNotContain("Unmarked question", cleaned);
        Assert.Contains("Transcript Quality Review", cleaned);
    }

    [Fact]
    public void Question_context_expands_line_reference()
    {
        var lines = SummaryText.QuestionContext("What does \"Friese Decolleren\" refer to (L0002)?",
            "first line\nambiguous phrase\nthird line\nfourth line");
        Assert.Equal([1, 2, 3], lines.Select(l => l.Line));
        Assert.Equal("ambiguous phrase", lines[1].Text);
    }

    [Fact]
    public void Question_context_is_empty_without_reference_and_skips_bad_or_repeated_ranges()
    {
        Assert.Empty(SummaryText.QuestionContext("Who owns this action?", "one line"));
        Assert.Empty(SummaryText.QuestionContext("Where (L0009)?", "one line"));
        Assert.Equal(3, SummaryText.QuestionContext("(L0002) and (L0002)", "a\nb\nc\nd").Count);
    }

    [Theory]
    [InlineData("unknown")]
    [InlineData("unkown")]
    [InlineData("I don't know")]
    [InlineData("weet ik niet")]
    [InlineData("geen idee")]
    public void Unknown_answers_are_detected(string answer) => Assert.True(SummaryText.IsUnknownAnswer(answer));

    [Fact]
    public void Real_answer_is_not_unknown() => Assert.False(SummaryText.IsUnknownAnswer("It needs approval"));

    [Fact]
    public void Coordinates_are_removed_from_durable_summary()
    {
        const string summary = """
            | # | Decision | Evidence |
            |---|----------|----------|
            | 1 | Move repository | L0010-L0012 |

            - Open question (L0020, L0024-L0026)
            - Risk — L0030

            [IDENTITY] 1. Are Kees and Koos distinct?
            """;
        var cleaned = SummaryText.RemoveCoordinates(summary);
        Assert.DoesNotContain("Evidence", cleaned);
        Assert.DoesNotMatch(@"L\d{4}", cleaned);
        Assert.Contains("| 1 | Move repository |", cleaned);
        Assert.Contains("- Open question", cleaned);
        Assert.Contains("- Risk", cleaned);
        Assert.Contains("1. Are Kees and Koos distinct?", cleaned);
        Assert.DoesNotContain("[IDENTITY]", cleaned);
    }
}
