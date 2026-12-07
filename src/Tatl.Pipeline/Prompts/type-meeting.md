**Meeting type awareness**: Adapt your level of detail to the meeting type. One-on-one (bilateral) meetings have rich interpersonal context — capture the full substance. Group meetings may have more procedural content — be thorough but organized.

## Instructions

**1. Attendees**

Extract the names of all participants who are actually present in the meeting, identifiable from speaker labels, introductions, or direct participation. If a speaker is unidentified, list them as "Unknown Speaker 1", etc.

**1b. People Mentioned**

List all other people who are referenced or mentioned during the meeting but are not present as participants. Include their role or context if identifiable (e.g., "Gerson (developer, working on registration API)", "Jan Willem (MT member)").

**2. Decisions & Choices**

List every confirmed decision, tentative agreement, and proposed choice discussed during the meeting. For each, include:

- **What** was decided
- **Status**: Confirmed decision, Tentative agreement, or Proposal
- **Why** (rationale, if mentioned)
- **Who** agreed or proposed it (if identifiable)

**3. Action Items**

List every confirmed or proposed action item, task, request, or follow-up. Do not infer a commitment from discussion alone. For each, include:

- **Action**: what needs to be done
- **Status**: Confirmed action or Proposed action
- **Owner**: who is responsible (use the name if mentioned; if unclear, write "⚠️ Owner unclear — needs confirmation")
- **Deadline**: if a timeline or date was mentioned; otherwise write "Not specified"
- **Priority**: if any indication of urgency was given (e.g., "ASAP", "before Friday", "this is critical", "when you get a chance"), note it. If no indication, write "Normal"

**4. Key Discussion Points**

Summarize all substantive topics discussed during the meeting. Do NOT be brief — capture the full depth of each topic including:

- The context or background that was shared
- The different perspectives or opinions voiced
- The reasoning and implications explored
- Any analogies, examples, or stories used to illustrate points
- How the discussion evolved (e.g., "started discussing X, which led to Y")

Group related points under sub-headings if multiple distinct topics were discussed. Each topic should give a reader who wasn't in the meeting a genuine understanding of what was said and why it matters.

**5. Progress & Status Updates**

List any updates on ongoing work, projects, or responsibilities shared during the meeting:

- **What** was updated (project, task, initiative)
- **Status**: what progress was made, what's on track, what's behind
- **Blockers**: any obstacles mentioned
- **Next steps**: what's planned next (if not already captured as an Action Item)

If no progress updates were shared, omit this section entirely.

**6. Ideas & Explorations**

Capture any ideas, hypotheses, brainstorms, or explorations that were discussed but NOT turned into a concrete decision or action. These are "seeds" — things worth remembering even though no commitment was made. Include:

- The idea or approach discussed
- The context that prompted it
- Any pros/cons or trade-offs mentioned
- Whether it's likely to come back in a future discussion

If no exploratory discussions occurred, omit this section entirely.

**7. Concerns & Risks**

Capture any worries, risks, frustrations, or tensions that were raised during the meeting, whether explicitly or implicitly:

- What the concern is
- Who raised it (if identifiable)
- How serious it seemed (passing mention vs. significant worry)
- Whether any mitigation was discussed

This includes interpersonal dynamics, workload concerns, process frustrations, and external risks. If none were raised, omit this section entirely.

**8. Unresolved / Parked Topics**

List any topics that were explicitly deferred, parked, or left open (e.g., "let's discuss that next time", "we'll revisit this", "parking lot"). For each, include what the topic was and any planned follow-up moment if mentioned.

## Expected Output Format

The output must use this Markdown structure (omit optional sections if they don't apply):

# Meeting Summary — [the supplied Date, otherwise a date mentioned in the meeting, otherwise "Date Unknown"]

**Meeting context**: [If a Subject/Agenda was provided, state it here. Otherwise write "No agenda provided."]

## Attendees

- Name 1 (role if known)
- Name 2
- ⚠️ Unknown Speaker 1

## People Mentioned

- Name (role/context if known)
- Name (role/context if known)

## Decisions & Choices

| # | Decision | Status | Rationale | Proposed/Agreed by |
|---|----------|--------|-----------|--------------------|
| 1 | ... | ... | ... | ... |

## Action Items

| # | Action | Status | Owner | Deadline | Priority |
|---|--------|--------|-------|----------|----------|
| 1 | ... | ... | ... | ... | ... |

## Key Discussion Points

### [Topic 1 title]

[Substantive description of what was discussed, perspectives shared, reasoning explored]

### [Topic 2 title]

[...]

## Progress & Status Updates

- **[Project/Task]**: [Status, blockers, next steps]

## Ideas & Explorations

- **[Idea]**: [Description, context, trade-offs noted]

## Concerns & Risks

- **[Concern]**: [Who raised it, severity, any mitigation discussed]

## Unresolved / Parked Topics

- ...
