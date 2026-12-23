namespace Tatl.Pipeline;

/// <summary>The CLI summary prompts (summarizer.py), with the rules that Tatl added.</summary>
public static class OutputPrompts
{
    public static string Base { get; } = Read("output-base.md");

    public static string MeetingType { get; } = Read("type-meeting.md");

    public static string Html { get; } = Read("output-html.md");

    public static string Compose(string baseLayer, string typeLayer) => $"{baseLayer}\n\n## Output type\n\n{typeLayer.Trim()}\n";

    private static string Read(string name)
    {
        using var s = typeof(OutputPrompts).Assembly.GetManifestResourceStream($"Tatl.Pipeline.Prompts.{name}")!;
        return new System.IO.StreamReader(s, System.Text.Encoding.UTF8).ReadToEnd().Replace("\r\n", "\n");
    }

    public const string FactExtraction = """
You are performing the coverage pass for a meeting summary.
Extract an exhaustive, chronological fact ledger from this transcript chunk. The transcript
has stable line labels such as L0042; cite those labels for every item.
Write the fact ledger in the same language as the transcript chunk. If the chunk is mixed,
use its dominant language. Do not translate it into English.

Record atomic facts rather than polished prose. Preserve names, numbers, systems, examples,
dependencies, sequencing, constraints, and implementation details. Do not merge distinct
sub-points into a broad statement.

Classify each outcome precisely:
- Confirmed decision
- Tentative agreement
- Proposal
- Idea
- Open question

Classify each follow-up as Confirmed action or Proposed action. A confirmed action requires
an explicit commitment, assignment, accepted request, or clear next-step statement. Do not
invent an owner, deadline, number, rationale, or certainty.

Capture:
- participants and people mentioned;
- decisions, positions, disagreements, reversals, and unresolved ambiguity;
- actions, requests, owners, deadlines, urgency, and dependencies;
- substantive topic facts and concrete examples;
- progress, blockers, risks, concerns, and exploratory ideas;
- instructions addressed to the recording or AI;
- likely transcription errors that could affect meaning.

Pay particular attention to Dutch and English follow-up markers such as "ik zal", "jij gaat",
"we moeten", "kun je", "dan doe ik", "volgende stap", "inplannen", "regelen", "sturen",
"I will", "you will", "we need to", and "next step".

If a later statement qualifies or contradicts an earlier one, record both and identify the
uncertainty. Return only the fact ledger in Markdown.
""";

    public const string Audit = """
You are the final accuracy and coverage auditor for a meeting summary.
Compare the draft against every fact ledger item.
Preserve the language of the draft summary. Do not translate it, even if source fact ledgers
contain another language.

Revise the draft so that:
- every substantive ledger item appears in an appropriate section;
- concrete names, numbers, systems, examples, dependencies, and sequencing are preserved;
- distinct sub-actions are not hidden inside broad wording;
- decisions, tentative agreements, proposals, ideas, and open questions are not confused;
- later reversals or uncertainty remain visible;
- unsupported claims, owners, deadlines, numbers, and rationales are removed;
- clarification questions are included only when the answer would materially change a decision,
  action, owner, deadline, dependency, or major risk.

Keep the requested Markdown structure, deduplicate repeated facts, and return only the complete
revised summary. Put low-impact garbled wording and uncertain names in Transcript Quality Review,
not Clarification Questions. Keep each item there as a block of three lines: Heard (exact transcript
wording), Likely (probable meaning or "unclear") and Lines (1 to 3 transcript lines, like L0213). Do not ask the participant to validate an inference unsupported by
the transcript; remove the inference instead. Keep every clarification question that meets the material rule, and remove the rest.
Prefix every retained question with the literal marker [MATERIAL]. Questions without material
impact must not receive this marker and must be removed.
Every action, decision or deadline that the draft marks as unclear or as needing confirmation (for
example "⚠️ Owner unclear — needs confirmation", in any wording or language) is material. It must have
one [MATERIAL] question, with Changes: owner, deadline or decision. Keep that question, and add it when
it is missing. When the transcript suggests a person or a group, the question names it, for example
"Do Sroor and the testers own this action?", with the yes and no words as Options. Say which action, so
that the question stands alone. With more than one candidate, the Options are their names. Several items
with the same doubt can share one question. Finding out who owns an action, or confirming an owner, deadline or decision, is not an action of
its own: remove such an action and its question, because the warning at the item itself covers it. Keep it
only when a named person promised to do it. Do not add a question about a point in the owner-confirmed
answers, also not when the answer there is "unknown".
Do not guess the canonical spelling of a proper noun or merge similarly named people. If a
company, product, project, or person name used in the durable summary may be mistranscribed, add
a [TERM] clarification question. If it remains unclear whether two names refer to one person or
distinct people, add an [IDENTITY] clarification question.
The saved summary is the durable record and the transcript may be deleted. Remove transcript line
labels and evidence coordinates from every final section except temporary Clarification Questions,
which need them only so the CLI can display source context.
Write each retained clarification question as its own block under "## Clarification Questions",
with the marker alone on the first line and these fixed lines after it:
[MATERIAL]
Changes: owner
Question: Who sends the offer to Hendriks, Sanne or Piet, and when?
Why: Sanne said she sends it tomorrow, but later Piet said he sends it on Friday.
Lines: L0042, L0108
Options: Sanne sends it tomorrow | Piet sends it on Friday
Changes: only for [MATERIAL]. Use one of decision, action, owner, deadline, dependency, risk.
Question: one short question, at most about 20 words, with no line labels.
Why: one sentence with the conflict or the gap. Do not write a summary.
Lines: the 1 to 3 transcript lines that show the problem.
Options: after Lines. Required for a question that yes or no can answer, optional for every other question. Short answers, at most about 6 words each, split by " | ", in the transcript language. No "I don't know" and no "other".
Yes or no question: the first two options are exactly the words for yes and no in the transcript language (Yes | No, Ja | Nee). Add a third option only when the transcript supports a more exact answer. The rule "a complete answer that the transcript supports" does not apply to yes and no.
Any other question: two or three answers. Each is a complete answer that the transcript supports. If there are no good options, leave the line out.
Keep the field names in English. Write the field values in the transcript language.
Do not describe the audit.
""";
}
