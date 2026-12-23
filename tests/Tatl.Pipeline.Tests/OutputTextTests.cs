using Tatl.Pipeline;

namespace Tatl.Pipeline.Tests;

public sealed class OutputTextTests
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
        const string output = """
            ## Clarification Questions

            1. What does a garbled phrase mean (L0002)?
            2. [MATERIAL] Was the migration approved or proposed? **Why this matters**: it changes the decision status.
            """;
        Assert.Equal(["Was the migration approved or proposed? **Why this matters**: it changes the decision status."],
            OutputText.ExtractQuestions(output));
    }

    [Fact]
    public void All_supported_markers_are_returned()
    {
        const string output = """
            ## Clarification Questions

            [MATERIAL] 1. What were Bas's other concerns?
            [TERM] 2. Is the company name FettyMart or Vertimart?
            [IDENTITY] 3. Are Kees and Koos the same person?
            """;
        Assert.Equal(["What were Bas's other concerns?", "Is the company name FettyMart or Vertimart?", "Are Kees and Koos the same person?"],
            OutputText.ExtractQuestions(output));
    }

    [Fact]
    public void Structured_items_are_parsed_into_parts()
    {
        const string output = """
            ## Clarification Questions

            [MATERIAL]
            Changes: owner
            Question: Who sends the offer to Hendriks, Sanne or Piet, and when?
            Why: Sanne said tomorrow, but Piet said Friday.
            Lines: L0042, L0108
            [TERM]
            Question: Is it FettyMart or Vertimart?
            Why: The name is spelled both ways.
            Lines: L0007
            [IDENTITY]
            Question: Are Kees and Koos the same person?
            """;
        var items = OutputText.ExtractQuestionItems(output);
        Assert.Equal(["material", "term", "identity"], items.Select(i => i.Kind));
        Assert.Equal(["owner", null, null], items.Select(i => i.Changes));
        Assert.Equal("Who sends the offer to Hendriks, Sanne or Piet, and when?", items[0].Question);
        Assert.Equal("Sanne said tomorrow, but Piet said Friday.", items[0].Why);
        Assert.Equal([42, 108], items[0].Lines);
        Assert.Equal([7], items[1].Lines);
        Assert.Null(items[2].Why);
        Assert.Empty(items[2].Lines);
        Assert.StartsWith("Changes: owner", items[0].Raw);
        Assert.EndsWith("Lines: L0042, L0108", items[0].Raw);
        Assert.Equal(items.Select(i => i.Raw), OutputText.ExtractQuestions(output));
    }

    [Theory]
    [InlineData("[MATERIAL] Wie schrijft de brief, Anna of Bram (L0273–L0276)? **Why this matters**: eigenaar van actie 3 is onbekend.", "Wie schrijft de brief, Anna of Bram?", "eigenaar van actie 3 is onbekend.", new[] { 273, 276 })]
    [InlineData("[TERM] Is it Contoso or Kontoso (L0012)? Why this matters: the client name is in the summary.", "Is it Contoso or Kontoso?", "the client name is in the summary.", new[] { 12 })]
    [InlineData("[MATERIAL] Who approved the budget (L0007)?", "Who approved the budget (L0007)?", null, new[] { 7 })]
    public void Legacy_item_is_split_into_question_and_why(string item, string question, string? why, int[] lines)
    {
        var parsed = Assert.Single(OutputText.ExtractQuestionItems("## Clarification Questions\n\n" + item + "\n"));
        Assert.Equal(question, parsed.Question);
        Assert.Equal(why, parsed.Why);
        Assert.Equal(lines, parsed.Lines);
        Assert.Null(parsed.Changes);
        Assert.Equal(item[(item.IndexOf(']') + 2)..], parsed.Raw);
    }

    [Fact]
    public void Base_prompt_uses_the_block_format()
    {
        Assert.DoesNotContain("Why this matters", OutputPrompts.Base);
        Assert.Contains("Question:", OutputPrompts.Base);
        Assert.Contains("Why:", OutputPrompts.Base);
        Assert.Contains("Lines:", OutputPrompts.Base);
    }

    [Fact]
    public void Both_prompts_require_yes_and_no_for_a_yes_no_question()
    {
        foreach (var prompt in new[] { OutputPrompts.Base, OutputPrompts.Audit })
            foreach (var part in new[]
            {
                "Required for a question that yes or no can answer",
                "the first two options are exactly the words for yes and no in the transcript language (",
                "Ja | Nee",
                "Add a third option only when the transcript supports a more exact answer.",
                "does not apply to yes and no.",
                "Any other question: two or three answers. Each is a complete answer that the transcript supports. If there are no good options, leave the line out.",
            })
                Assert.Contains(part, prompt);
    }

    [Fact]
    public void Identity_example_block_has_yes_and_no()
    {
        var example = OutputPrompts.Base[OutputPrompts.Base.LastIndexOf("[IDENTITY]\n", StringComparison.Ordinal)..];
        Assert.Equal(["Yes", "No"], One(example.Trim()).Options);
    }

    [Fact]
    public void A_yes_no_block_in_Dutch_gives_two_options() =>
        Assert.Equal(["Ja", "Nee"], One("[IDENTITY]\nQuestion: Zijn Kees en Koos dezelfde persoon?\nWhy: Twee namen.\nLines: L0001\nOptions: Ja | Nee").Options);

    [Fact]
    public void Old_free_text_item_keeps_the_whole_text()
    {
        var item = Assert.Single(OutputText.ExtractQuestionItems("## Clarification Questions\n\n1. [MATERIAL] Who owns X (L0002, L0005)?\n"));
        Assert.Equal("Who owns X (L0002, L0005)?", item.Question);
        Assert.Equal(item.Question, item.Raw);
        Assert.Null(item.Why);
        Assert.Null(item.Changes);
        Assert.Equal([2, 5], item.Lines);
    }

    [Fact]
    public void Unknown_changes_is_null_and_missing_lines_come_from_the_question()
    {
        var item = Assert.Single(OutputText.ExtractQuestionItems("## Clarification Questions\n[MATERIAL]\nChanges: banana\nQuestion: Who owns X (L0003)?\nWhy: Unclear."));
        Assert.Null(item.Changes);
        Assert.Equal([3], item.Lines);
    }

    [Fact]
    public void No_clarification_gives_no_items() =>
        Assert.Empty(OutputText.ExtractQuestionItems("## Clarification Questions\n\nNo clarification needed.\n"));

    [Fact]
    public void Audit_prompt_asks_for_the_structured_fields()
    {
        foreach (var part in new[] { "Question:", "Why:", "Lines:", "Changes:", "[MATERIAL]", "[TERM]", "[IDENTITY]", "materially change" })
            Assert.Contains(part, OutputPrompts.Audit);
    }

    [Fact]
    public void Missing_or_empty_section_gives_no_questions()
    {
        Assert.Empty(OutputText.ExtractQuestions("# Summary\n\nText."));
        Assert.Empty(OutputText.ExtractQuestions("## Clarification Questions\n\nNo clarification needed.\n"));
    }

    [Fact]
    public void Unaskable_section_is_removed()
    {
        const string output = """
            # Summary

            ## Clarification Questions

            1. Unmarked question that the CLI will not ask.

            ## Transcript Quality Review

            1. Garbled phrase.
            """;
        var cleaned = OutputText.RemoveQuestionsSection(output);
        Assert.DoesNotContain("Clarification Questions", cleaned);
        Assert.DoesNotContain("Unmarked question", cleaned);
        Assert.Contains("Transcript Quality Review", cleaned);
    }

    [Fact]
    public void Question_context_expands_line_reference()
    {
        var lines = OutputText.QuestionContext("What does \"Friese Decolleren\" refer to (L0002)?",
            "first line\nambiguous phrase\nthird line\nfourth line");
        Assert.Equal([1, 2, 3], lines.Select(l => l.Line));
        Assert.Equal("ambiguous phrase", lines[1].Text);
    }

    [Fact]
    public void Question_context_is_empty_without_reference_and_skips_bad_or_repeated_ranges()
    {
        Assert.Empty(OutputText.QuestionContext("Who owns this action?", "one line"));
        Assert.Empty(OutputText.QuestionContext("Where (L0009)?", "one line"));
        Assert.Equal(3, OutputText.QuestionContext("(L0002) and (L0002)", "a\nb\nc\nd").Count);
    }

    [Theory]
    [InlineData("unknown")]
    [InlineData("unkown")]
    [InlineData("I don't know")]
    [InlineData("weet ik niet")]
    [InlineData("geen idee")]
    public void Unknown_answers_are_detected(string answer) => Assert.True(OutputText.IsUnknownAnswer(answer));

    [Fact]
    public void Real_answer_is_not_unknown() => Assert.False(OutputText.IsUnknownAnswer("It needs approval"));

    [Fact]
    public void Coordinates_are_removed_from_durable_output()
    {
        const string output = """
            | # | Decision | Evidence |
            |---|----------|----------|
            | 1 | Move repository | L0010-L0012 |

            - Open question (L0020, L0024-L0026)
            - Risk — L0030

            [IDENTITY] 1. Are Kees and Koos distinct?
            """;
        var cleaned = OutputText.RemoveCoordinates(output);
        Assert.DoesNotContain("Evidence", cleaned);
        Assert.DoesNotMatch(@"L\d{4}", cleaned);
        Assert.Contains("| 1 | Move repository |", cleaned);
        Assert.Contains("- Open question", cleaned);
        Assert.Contains("- Risk", cleaned);
        Assert.Contains("1. Are Kees and Koos distinct?", cleaned);
        Assert.DoesNotContain("[IDENTITY]", cleaned);
    }

    [Theory]
    [InlineData("5. [MATERIAL] [TERM] \"ABC\" (L0183: \"door ABC\"; L0242: \"via ABC\"). Is dit een systeem? **Why this matters**: naam in de samenvatting.", "term", "\"ABC\". Is dit een systeem?", new[] { 183, 242 })]
    [InlineData("7. [MATERIAL] [IDENTITY] Zijn Anna en Ana dezelfde persoon (L0020, L0031)? **Why this matters**: x", "identity", "Zijn Anna en Ana dezelfde persoon?", new[] { 20, 31 })]
    public void Legacy_double_marker_and_quoted_lines_are_cleaned(string item, string kind, string question, int[] lines)
    {
        var parsed = Assert.Single(OutputText.ExtractQuestionItems("## Clarification Questions\n\n" + item + "\n"));
        Assert.Equal(kind, parsed.Kind);
        Assert.Equal(question, parsed.Question);
        Assert.Equal(lines, parsed.Lines);
        Assert.Null(parsed.Changes);
        Assert.Equal(item[(item.IndexOf(']') + 2)..], parsed.Raw);
    }

    [Fact]
    public void ExtractDoubts_parses_blocks_legacy_lists_and_junk_lines()
    {
        var blocks = OutputText.ExtractDoubts("# S\n\n## Transcript Quality Review\n\nHeard: a\nLikely: b\nLines: L0213\n\nHeard: c\nLikely: unclear\nLines: L0012, L0040\n\n## Clarification Questions\n");
        Assert.Equal(2, blocks.Count);
        Assert.Equal([213], blocks[0].Lines);
        Assert.Equal([12, 40], blocks[1].Lines);
        Assert.Equal("b", blocks[0].Likely);

        var legacy = OutputText.ExtractDoubts("## Transcript Quality Review\n\n1. one\n2. two\n3. three\n");
        Assert.Equal(["one", "two", "three"], legacy.Select(d => d.Heard));
        Assert.All(legacy, d => { Assert.Empty(d.Likely); Assert.Empty(d.Lines); });

        Assert.Empty(OutputText.ExtractDoubts("# S\n\nText\n"));
        var junk = OutputText.ExtractDoubts("## Transcript Quality Review\n\nHeard: a\nLikely: b\nLines: somewhere\n");
        Assert.Single(junk);
        Assert.Empty(junk[0].Lines);
    }

    [Fact]
    public void RemoveQualitySection_removes_between_headings_and_at_the_end()
    {
        Assert.Equal("# S\n\n## Next\n\nx", OutputText.RemoveQualitySection("# S\n\n## Transcript Quality Review\n\nHeard: a\n\n## Next\n\nx\n"));
        Assert.Equal("# S\n\ntext", OutputText.RemoveQualitySection("# S\n\ntext\n\n## Transcript Quality Review\n\n1. a\n"));
    }

    private static QuestionItem One(string block) =>
        Assert.Single(OutputText.ExtractQuestionItems("## Clarification Questions\n\n" + block + "\n"));

    [Theory]
    [InlineData("A | B", new[] { "A", "B" })]
    [InlineData("A | B | C | D | E", new[] { "A", "B", "C" })]
    [InlineData(" A |  | B | | ", new[] { "A", "B" })]
    [InlineData("A | a | B", new[] { "A", "B" })]
    public void Options_are_trimmed_deduplicated_and_cut_to_three(string line, string[] expected)
    {
        var q = One($"[TERM]\nQuestion: Is it A or B?\nWhy: Both.\nLines: L0001\nOptions: {line}");
        Assert.Equal(expected, q.Options);
        Assert.Equal("Both.", q.Why);
        Assert.Equal([1], q.Lines);
        Assert.DoesNotContain("Options", q.Raw);
    }

    [Theory]
    [InlineData("[MATERIAL]\nChanges: owner\n")]
    [InlineData("[TERM]\n")]
    [InlineData("[IDENTITY]\n")]
    public void Options_are_read_in_every_kind(string head)
    {
        var q = One(head + "Question: Who?\nWhy: Two.\nLines: L0001\nOptions: Anna | Bram");
        Assert.Equal(["Anna", "Bram"], q.Options);
    }

    [Fact]
    public void A_block_without_the_line_has_no_options()
    {
        Assert.Empty(One("[TERM]\nQuestion: Who?\nWhy: Two.\nLines: L0001").Options);
        Assert.Empty(One("[TERM]\nQuestion: Who?\nOptions:\n").Options);
    }

    [Fact]
    public void Removing_a_kept_question_ignores_its_options()
    {
        var draft = "# S\n\n## Clarification Questions\n\n[TERM]\nQuestion: Is it A or B?\nWhy: x\nLines: L0001\nOptions: A | B\n";
        Assert.DoesNotContain("Clarification", AnswerPairs.DropAnswered(draft, [new AnswerItem("Is it A or B?", "A")]));
    }

    public static TheoryData<string> Headings => new()
    {
        "# Clarification Questions", "## Clarification Questions", "### Clarification Questions", "#### Clarification Questions",
        "## 11. Clarification Questions", "## Clarification Questions:", "**11. Clarification Questions**",
        "**Clarification Questions**:", "## **Clarification Questions:**",
    };

    [Theory]
    [MemberData(nameof(Headings))]
    public void Every_heading_form_gives_one_question_and_the_next_section_stays(string heading)
    {
        var draft = $"# S\n\n{heading}\n\n[TERM]\nQuestion: Is it A or B?\nWhy: Both.\nLines: L0001\nOptions: A | B\n\n## Next\n\nOptions: rent\n";
        var item = Assert.Single(OutputText.ExtractQuestionItems(draft));
        Assert.Equal("Is it A or B?", item.Question);
        var removed = OutputText.RemoveQuestionsSection(draft);
        Assert.DoesNotContain("Is it A or B?", removed);
        Assert.Contains("## Next\n\nOptions: rent", removed);
        Assert.DoesNotContain("A | B", OutputText.RemoveOptions(draft));
        Assert.Contains("Options: rent", OutputText.RemoveOptions(draft));
        Assert.Equal("# S\n\n## Next\n\nOptions: rent", OutputText.RemoveQuestions(draft, _ => true).Replace("\n\n\n", "\n\n"));
    }

    [Theory]
    [InlineData("[TERM]\n")]
    [InlineData("- [TERM]\n")]
    [InlineData("* [TERM]\n")]
    [InlineData("**[TERM]**\n")]
    [InlineData("1. [TERM]\n")]
    [InlineData("- **[TERM]**\n")]
    [InlineData("1. **[TERM]**\n\n")]
    [InlineData("**1. [TERM]**\n")]
    [InlineData("### [TERM]\n")]
    [InlineData("### 1. [TERM]\n\n")]
    public void Every_marker_form_gives_one_question(string marker)
    {
        var item = Assert.Single(OutputText.ExtractQuestionItems($"## Clarification Questions\n\n{marker}Question: Is it A or B?\nWhy: Both.\nLines: L0001\n"));
        Assert.Equal(("term", "Is it A or B?", "Both."), (item.Kind, item.Question, item.Why));
        Assert.Equal([1], item.Lines);
    }

    [Theory]
    [InlineData("- [TERM] Question: Is it A or B? Why: Both. Lines: L0001")]
    [InlineData("**[TERM] Question: Is it A or B?**\nWhy: Both.\nLines: L0001")]
    [InlineData("- [TERM]\n  - **Question:** Is it A or B?\n  - **Why**: Both.\n  - Lines: L0001")]
    public void Decorated_and_one_line_blocks_are_parsed(string block)
    {
        var item = One(block);
        Assert.Equal(("Is it A or B?", "Both."), (item.Question, item.Why));
        Assert.Equal([1], item.Lines);
    }

    [Fact]
    public void A_marked_block_under_a_translated_heading_is_a_question()
    {
        const string draft = "## Verduidelijkingsvragen\n\n[TERM]\nQuestion: A of B?\nLines: L0001\n\nGewone tekst.\n";
        Assert.Equal("A of B?", Assert.Single(OutputText.ExtractQuestionItems(draft)).Question);
        Assert.Equal("## Verduidelijkingsvragen\n\n1. A of B?\n\nGewone tekst.\n", OutputText.MakeQuestionsReadable(draft));
    }

    [Fact]
    public void Ordinary_text_with_square_brackets_gives_no_question()
    {
        const string text = "# S\n\nThe [TERM] sheet is due.\n- [ ] send it\n- [term] lower case\n- [Anna] owns [MATERIAL] costs.\n";
        Assert.Empty(OutputText.ExtractQuestionItems(text));
        Assert.Equal(text, OutputText.MakeQuestionsReadable(text));
    }

    [Fact]
    public void Open_questions_become_readable_text_and_other_text_stays()
    {
        const string draft = "## Clarification Questions\n\n[MATERIAL]\nChanges: owner\nQuestion: Who owns X?\nWhy: \"ABC\" (L0183: \"door\") is unclear at L0184.\nLines: L0183\n\n" +
            "[TERM] Is it A or B (L0002)? **Why this matters**: both.\n- Unmarked note.\n\n## Next\n\nLines: of code\n";
        Assert.Equal("## Clarification Questions\n\n1. Who owns X?\n   \"ABC\" is unclear at.\n\n2. Is it A or B?\n   both.\n- Unmarked note.\n\n## Next\n\nLines: of code\n",
            OutputText.MakeQuestionsReadable(draft));
    }

    [Theory]
    [InlineData("### Clarification Questions")]
    [InlineData("**11. Clarification Questions**")]
    public void Quality_removal_keeps_the_following_question_section(string heading)
    {
        var draft = $"## Transcript Quality Review\n\nHeard: a\nLines: L0001\n\n{heading}\n\n[TERM]\nQuestion: Who?\nLines: L0002\n";
        Assert.Equal([1], Assert.Single(OutputText.ExtractDoubts(draft)).Lines);
        Assert.Contains("Who?", OutputText.RemoveQualitySection(draft));
    }

    [Theory]
    [InlineData("[MATERIAL]\nChanges:\n- owner\n- deadline\nQuestion: Who owns X?\nWhy: Two.\nLines: L0001\n")]
    [InlineData("[MATERIAL]\nQuestion: Who owns X?\n- Anna\n- Bram\n\nWhy: Two.\nLines: L0001\n")]
    public void A_list_inside_a_block_keeps_the_later_fields(string block)
    {
        var item = Assert.Single(OutputText.ExtractQuestionItems(block));
        Assert.StartsWith("Who owns X?", item.Question);
        Assert.Equal("Two.", item.Why);
        Assert.Equal([1], item.Lines);
        Assert.DoesNotContain("Lines", OutputText.MakeQuestionsReadable(block));
    }

    [Theory]
    [InlineData("- [TERM] Is it A or B? Why: Both. Lines: L0001")]
    [InlineData("- **[TERM]** **Question:** Is it A or B? **Why:** Both. **Lines:** L0001")]
    public void Inline_fields_are_split_from_free_and_bold_text(string block)
    {
        var item = Assert.Single(OutputText.ExtractQuestionItems(block));
        Assert.Equal(("Is it A or B?", "Both."), (item.Question, item.Why));
        Assert.Equal([1], item.Lines);
        Assert.Equal("1. Is it A or B?\n   Both.", OutputText.MakeQuestionsReadable(block));
    }

    [Fact]
    public void A_subheading_stays_inside_the_question_section()
    {
        const string draft = "## Clarification Questions\n\n### Material\n\n### [MATERIAL]\nQuestion: Who?\nLines: L0001\n\n## Next\n";
        Assert.Equal("## Next", OutputText.RemoveQuestionsSection(draft).Trim());
        Assert.Equal("## Next", OutputText.RemoveQuestions(draft, _ => true).Trim());
    }

    [Fact]
    public void Cleanup_keeps_punctuation_that_starts_a_word_and_empty_calls()
    {
        Assert.Equal("1. Is it Java or .NET, or Save()?",
            OutputText.MakeQuestionsReadable("[TERM] Is it Java or .NET, or Save() (L0001)?"));
    }

    [Fact]
    public void A_repeated_question_field_starts_a_new_item_of_the_same_kind()
    {
        const string draft = "### [MATERIAL]\nChanges: owner\nQuestion: A?\nWhy: x\nLines: L0001\n\nChanges: risk\nQuestion: B?\nWhy: y\nLines: L0002";
        var items = OutputText.ExtractQuestionItems(draft);
        Assert.Equal([("material", "owner", "A?"), ("material", "risk", "B?")], items.Select(q => (q.Kind, q.Changes!, q.Question)));
        Assert.Equal("1. A?\n   x\n\n2. B?\n   y", OutputText.MakeQuestionsReadable(draft));
        var kept = OutputText.RemoveQuestions(draft, q => q.Question == "A?");
        Assert.Equal(("material", "B?"), Assert.Single(OutputText.ExtractQuestionItems(kept).Select(q => (q.Kind, q.Question))));
    }

    [Fact]
    public void A_bold_line_under_an_empty_marker_does_not_drop_the_question()
    {
        const string draft = "[TERM]\n**Tool name**\nQuestion: Which tool?\nLines: L0001";
        Assert.Equal("Which tool?", Assert.Single(OutputText.ExtractQuestionItems(draft)).Question);
        Assert.Equal("1. Which tool?", OutputText.MakeQuestionsReadable(draft));
    }

    [Fact]
    public void Text_directly_after_the_lines_value_stays()
    {
        Assert.Equal("1. Who?\nOrdinary text.",
            OutputText.MakeQuestionsReadable("[TERM]\nQuestion: Who?\nLines: L0002\nOrdinary text."));
    }

    [Theory]
    [InlineData("Lines:\n- L0183\n- L0184")]
    [InlineData("Lines:\n\n- L0183\n- L0184")]
    public void A_list_of_line_labels_belongs_to_the_block(string field)
    {
        var draft = $"[TERM]\nQuestion: Who?\nWhy: x\n{field}\n- Unmarked note.";
        Assert.Equal([183, 184], Assert.Single(OutputText.ExtractQuestionItems(draft)).Lines);
        Assert.Equal("1. Who?\n   x\n- Unmarked note.", OutputText.MakeQuestionsReadable(draft));
    }
}
