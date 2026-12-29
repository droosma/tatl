# Decisions

This file keeps the decisions from the finished plan files and design mockups, with their reasons. [`DESIGN.md`](../DESIGN.md) holds the main design. This file does not repeat it.

Sources: the plan files in `.factory/plans/`, the mockups `docs/design/mockup-date-groups.html` and `docs/design/mockup-questions.html`, and `.factory/cos-handoff.md`. The plan files and mockups of finished work were deleted on 2026-12-07, after this record was written. The GitHub issues keep the full task text. "Owner" means the owner said it. "Plan default" means the plan writer chose it and the owner did not object.

## Upload and recordings

- Tatl uses no streaming transcription. Convert, Transcribe and Correct start by themselves after the upload, and Fast transcription stays. Date: 2026-12-04 (#152).
- The add screen opens after Share and after Choose file. The upload starts at once, and Transcribe waits for Save so that it uses the chosen language. See [Pipeline as a state machine](../DESIGN.md#pipeline-as-a-state-machine) for the 10-minute rule. Date: 2026-12-04 (#154, #156).
- The service worker uploads with its own small fetch-based tus client, because tus-js-client uses XHR and a service worker has no XHR. Pages keep tus-js-client. A web lock makes sure that only one uploader runs per file. Plan default, 2026-12-04 (#157).
- iOS is out of scope for the add, install and offline work. Date: 2026-12-04 (#153).
- Choose file accepts audio types only. `.webm` is replaced by `audio/webm`, because Android maps `.webm` to `video/webm` and then offers the camera. Date: 2026-12-06 (#314).
  - Known limit, accepted: Chrome always adds "Voice recorder" when the picker accepts an audio type. Nothing in Tatl can remove it.
- Language is a select. The first and default option is "Auto-detect (Dutch or English)" (`nl-NL,en-US`), the same as the CLI, which turns on Azure language detection for more than one locale. A stored value that is not in the list shows as an extra option and is kept. Owner request, 2026-12-04 (#150).
- Several files are built in two slices. Slice 1: several files give several recordings that upload in parallel. Slice 2: several files can become one recording. Owner, 2026-12-06 (#334, #335, #336, #337).
- The add screen stacks one compact card per file. Each card names its file and has its own Save. One file keeps the single-card screen. Owner, 2026-12-06 (#335).
- The outbox uploads at most 3 files at the same time. One failed upload does not stop the others. Plan default, 2026-12-06 (#334).
- "Join into one recording" orders the files by file time, and the owner can move them up and down. The switch is off by default. It is disabled after any file has finished uploading as a separate recording. Owner and plan, 2026-12-06 (#337).
- Tatl has no upload quota per user. Owner, 2026-12-07 (answer to security review finding L2 of 2026-12-05).
- Delete is a hard delete with no trash. It removes the database rows first, in one transaction, and then the artifact folder. A recording in any state can be deleted. Owner request, 2026-12-04 (#186, #280).
- The delete message on the home page is a bottom toast that hides after 4 seconds. The first version wrote it at the top of the page, and it stayed there. Owner report, 2026-12-06 (#312).
  - Rejected option: the inline status line at the top of the home page.

## Export and import

The rules are in [Export and import](../DESIGN.md#export-and-import).

- An export is per person: one zip with `settings` and `items`, and a folder per item with a small JSON file and its files. The Speech key and the Claude token are not in it. Owner, 2026-12-26 (#799).
- The import only adds. It never changes or deletes what is there, so a file can be imported again. Date: 2026-12-26 (#799).
- The step records go with the recording, so a step with a valid artifact does not run again after an import. Date: 2026-12-26 (#799).
- Out of scope: an export of all people by an admin, a password on the file, scheduled exports, an export of selected recordings, other formats, and a sync between two Tatls. Date: 2026-12-26 (#799).

## Pipeline and Claude steps

- Prompts from the CLI are ported word for word. The English section headings stay, because the question parser depends on the heading "Clarification Questions". Date: 2026-12-04 (#86).
- The recording title is the subject. It is not part of the output fingerprint, because the owner edits the title after the pipeline starts. Plan default, 2026-12-04 (#86).
- A failed integration of the answers fails the step. Retry runs it again with the stored answers. The CLI saves the summary without the answers. Plan default, 2026-12-04 (#86). See also "Two differences from the CLI" in [LLM provider](../DESIGN.md#llm-provider).
- A Done recording without an output gets a manual button. It is not queued by itself. Plan default, 2026-12-04 (#86).
- The `claude` child process gets a fixed, short environment with the tenant's token only. Reason: a host login or an `ANTHROPIC_*` variable must never serve a tenant. Date: 2026-12-03 (#63, #64).
- Tatl never logs Claude stdout, because it holds transcript text. Failure reasons are short codes. Date: 2026-12-03 (#63).
- Steps are built-in, in a fixed order. Steps that the owner defines with an own prompt are out of scope. Owner, 2026-12-05 (#211, #224).
- "Summary" is renamed to "output" in all names and labels, because a summary is only one output type. The seeded Meeting type keeps "Summarizing" and "Tattling" as its own status text. Owner, 2026-12-05 (#218).
  - Done recordings keep their old files. Readers try `output.md` first, then `summary.md`. No file is renamed on disk (#218).
- Output types are prompt layers. See [Pipeline as a state machine](../DESIGN.md#pipeline-as-a-state-machine) ("Output types"). The owner can add, edit, copy and delete a type. Every tenant gets "Meeting" first. Owner, 2026-12-04 (#159, #161, #163).
  - Out of scope: a default type, a type per tag, an automatic rerun when a type changes, sharing types, and an editable base layer (#159).
  - The only type is used without asking: when the owner has exactly one type, a new recording gets it at upload and the add page selects it. With two or more types Tatl still asks, and there is still no default among several. Owner, 2026-12-17 (#418).

## Questions

- The cap of three questions is removed. Tatl asks every question that meets the material rule. Reason: the owner found that a draft always had three questions, and the cap came from the prompt, not from the rule. Owner report, 2026-12-04 (#160).
- The questions card shows one question per slide, like a picture carousel, with Back, Next, dots, swipe and arrow keys. Owner request, 2026-12-04 (#190).
- Claude writes each question as a fixed block: `Changes:` (material only), `Question:`, `Why:`, `Lines:`. The field names stay English. The values use the transcript language. Owner, 2026-12-06 (#302, #308).
- The model names what a MATERIAL question changes: decision, action, owner, deadline, dependency or risk. The card shows it as a chip. Owner, 2026-12-06 (#302, #303).
- The context is layout A: one short snippet per cited line, in one box that scrolls on its own, with "More around" to add 3 lines. Reason: the old window ran from the first to the last cited line, about 100 lines. Owner, 2026-12-06 (#303).
  - Rejected option: layout B, a pinned question over the full transcript, with jump buttons and "N lines not shown" gaps.
- Ctrl+Enter goes to the next question and saves on the last one. Owner, 2026-12-06 (#303).
- Ctrl+Enter, Next and Back put the focus in the next answer field. Arrow keys and swipe keep the focus on the question label. Owner report, 2026-12-06 (#331).
- The arrow keys move between questions only when no input has focus. Owner, 2026-12-06 (#303).
  - Rejected option: the mockup proposal that the arrows also move when the answer is empty or the cursor is at its start or end.
- Help lines under form fields become "i" buttons with a popover. Owner, 2026-12-06 (#304).
- Old drafts are fixed in the parser, not by a rerun. The parser splits the legacy "**Why this matters**" items and cleans double markers and quoted line references. Date: 2026-12-06 (#308, #330).
- Question context lines come from the same transcript as the questions: named, else corrected, else raw. Owner report, 2026-12-07 (#349).

## Speakers and attendees

- Two labels may map to one attendee. Owner, 2026-12-05 (#231).
- "Ask Claude again" sends every excerpt shown, plus the output when it exists. "More excerpts" makes no Claude call. Owner, 2026-12-05 (#231).
- Speakers step through like questions. Next confirms the current speaker. Nothing is sent until "Save names and finish" on the last speaker. Reason: "Save names" ended the flow before all names were done. Owner report, 2026-12-06 (#324).
- Claude's reason sits behind an "i" button, not in a visible line. Owner, 2026-12-06 (#324).
- A label that the owner did not set gets the remaining free attendee pre-selected. Every select keeps all attendees and "Not an attendee". Owner, 2026-12-06 (#324).
- The speaker pane uses mockup C: a compact `‹ N / M ›` pager, "More" in the excerpt footer, and an icon "Ask Claude again" button beside the select. Owner, 2026-12-07 (#370).
  - Rejected options: mockup A (arrow pager) and mockup B (dots).
- Tags and attendees are chips with suggestions, as in Squirrel. Attendees keep their case. Tags are lower case. Owner, 2026-12-04 (#172, #173, #174).
- Tags and attendees first stayed organic, with no store and no management page. Owner, 2026-12-05 (#211). The owner replaced this on 2026-12-07 (next bullets).
- Attendees and tags are managed on the Settings page: rename, merge and delete across all recordings. Names come from recordings, so there is no separate "create". Owner and CoS default, 2026-12-07 (#352, #353).
  - Rejected option: automatic capitals for attendee names.
- A rename, merge or delete changes every recording and the suggestions. Finished outputs and named transcripts keep their text and are not marked outdated. The owner reruns a recording by hand when wanted. Owner, 2026-12-07 (#352).
- Quick select matches the start of any word, most used first. Enter or Tab picks the highlighted match. Esc closes the list so that Enter adds the typed text. The same rules apply to Tags. Owner, 2026-12-07 (#351).

## Corrections

- Tatl adds extra patch rules to the CLI rules, because the transcript is untrusted input. It rejects an empty patch, a patch longer than `2 × original + 40` characters, and a reply that changes more than half the lines of a chunk of 10 or more lines. Owner and review, 2026-12-03 (#69).
- Halving a failed chunk stops after 4 levels. Lines that are still unsafe keep their original text and are recorded as skipped. The CLI only printed a warning. Owner and review, 2026-12-03 (#69).
- Out of scope for the base Correct step: accept or reject per change, and a correction rerun after a model change. Date: 2026-12-03 (#63).
- An owner edit of a correction updates the transcript at once, with no Claude call. The output is marked outdated, and the owner presses Retry. Owner, 2026-12-06 (#325, #326).
- The Corrections section starts collapsed and has no strike-through. The pencil edits the "after" text. "Use original" restores the machine-heard text. Owner, 2026-12-06 (#326).
- Possible transcription errors leave the output. They join the Corrections table as "Not fixed" rows, and every row has the pencil. Owner, 2026-12-07 (#343, #344, #345).
  - Existing outputs are not rerun. Their old "Transcript Quality Review" section stays until a retry (#343).

## Output

- The output step sends the meeting date (`recordedAt ?? uploadedAt`) to Claude. Reason: the output said "Date Unknown" and quoted the file name as a date. The title may be a file name and is not a date source. Owner report, 2026-12-07 (#342).
  - The fingerprint does not change, so existing outputs are not marked outdated (#342).
- The download links have a number in pipeline order. The most refined file has the highest number. Owner, 2026-12-06 (#331).

## Obsidian inbox

The design is in [Obsidian inbox](../DESIGN.md#obsidian-inbox).

- The vault is in OneDrive, not in Git. Tatl does not write in it, because it needs work. Tatl delivers notes to an inbox, and another app of the owner files, links and enriches them. Owner, 2026-12-26 (#818).
- One inbox, and one note per recording. No choice of a folder per note and no suggestion from tags. Owner, 2026-12-26 (#818).
- The owner presses a button. Nothing is saved by itself. Owner, 2026-12-26 (#818).
- Only the app folder (`Files.ReadWrite.AppFolder`) and `offline_access`, never a wider permission. Reading the vault is a later step with its own permission. Owner, 2026-12-26 (#818).
- The sign-in uses a device code, because a Tatl at home has its own address and so no fixed return address to register at Microsoft (#818).
- The person can set the place of the inbox inside the folder of Tatl, for example `Meetings/Inbox`, and can move that folder in OneDrive. It stays one inbox (#833).
- A changed or moved note is normal. Tatl never overwrites a changed note; it writes a new one (#818, #822).

## Setup in the browser

The design is in [Setup in the browser](../DESIGN.md#setup-in-the-browser).

- The install on the host asks only what the host needs, and the browser asks the rest. Reason: a typing error in the Proxmox window showed only when the sign-in failed, and the numeric GitHub id had to be looked up by hand. Owner, 2026-12-26 (#808).
- The model is the setup of FreeRange: the key, the gate, the check at GitHub and the ticket for the first sign-in. Owner, 2026-12-26 (#808).
- A key opens the setup, and it is invalid when the setup is done. Tatl itself refuses direct visits afterwards. Owner, 2026-12-26 (#808).
- An install that exists never sees the setup, and anything unclear means closed (#808).
- A value of the environment wins over a stored value, so an install with an answers file keeps working without the browser (#808).
- Out of scope: other sign-in providers, a certificate or a proxy made by Tatl, a change of the address or of GitHub without `tatl-setup`, and the Speech and Claude steps. Date: 2026-12-26 (#808).

## Home list

- Text search and saved filters are out of scope. Date: 2026-12-05 (#212).
- The date groups use design D, the "fairy trail", with the sticky group labels of design B. The owner chose it in three mockup rounds. Owner, 2026-12-05 (#287).
- Firefox shows a text box for the week and month pickers. The owner accepted that. Owner, 2026-12-05 (#292).
- The confirm Delete in a row has a 400 ms double-tap guard. Owner accepted, 2026-12-05 (#291).
- Out of scope for the date groups: a Year choice in the period picker, an undo bar for delete, collapsing a group, and bulk delete. Date: 2026-12-05 (#287).

## Fairy and visual design

The look, voice and IP rules are in [Look and voice](../DESIGN.md#look-and-voice).

- "Tattle" is the word for the summary. The `Summarizing` label became "Tattling". Date: 2026-12-04 (#130, #133).
- One table in `web/lib/status.js` gives each state its label, chip, fairy line, glyph and tone. Date: 2026-12-04 (#133).
- No theme switch, no new fonts and no build step. The pages follow `prefers-color-scheme`. Date: 2026-12-04 (#130, #152).
- The pages update over a WebSocket, as in Squirrel. Polling stays as a fallback: 30 s while the socket is open, 5 s while it is closed. Owner, 2026-12-04 (#166, #167, #168).
- The fairy pose follows the step and the tone, not the state name, so a new waiting state gets the "needs you" pose without a code change. Date: 2026-12-04 (#166).
- Settings and Sign out moved into a profile menu, in the owner's design. GitHub avatars are out of scope. Owner, 2026-12-04 (#172, #176).
- The fairy is an inline SVG, so CSS can beat her wings. An `<img>` cannot animate its parts. Date: 2026-12-07 (#356, #357).
- Fairy motion may set CSSOM properties (`el.style`), which the CSP allows. This replaces the 2026-12-04 rule "never `element.style`". Date: 2026-12-07 (#356).
- The flight script (darts, drift, bank, dust) runs only on big moments: the recording page status card and "Output ready". The rest is CSS. Owner, 2026-12-07 (#356, #358).
- The small fairies have a slow wing beat (about 0.55 s). The flight lab keeps its fast flutter. Owner, 2026-12-07 (#357).
- Out of scope for the fairy reactions: new art or poses, sound, haptics and time-of-day moods. Date: 2026-12-07 (#356).
- Tatl has a landing page on GitHub Pages, like Squirrel. Screenshots use made-up data only. Owner request, 2026-12-05 (#295).

## Deploy and operations

The target and stack are in [Hosting and stack](../DESIGN.md#hosting-and-stack).

- The owner decided to fix every finding of the adversarial review before the first end-to-end smoke run. Owner, 2026-12-03 (#38).
- The Data Protection key ring is protected with a certificate from a file. Startup fails without it outside Development. Owner, 2026-12-03 (#42).
- Transcribe stores the raw Speech response before the completeness guard. A truncated transcript offers "Accept anyway", with no new Azure call. Owner, 2026-12-03 (#47).
- The owner copies the release files to the Proxmox host. The host and the LXC do not download from GitHub. Reason: the repository was private and no token may sit on the host. Date: 2026-12-04 (#96, #97).
- The `cosign` provenance check was cut, because it works only for a public repository. The plan said it returns when the repository is public. Date: 2026-12-04 (#96).
- Tatl owns guest ids 9200 to 9299 on the dev host, with the tag `tatl`. Plan default, 2026-12-04 (#96, #100).
- The first install on the dev host is done by the owner or the CoS session, never by a pooled worker. Workers never get access to the Proxmox host. Date: 2026-12-04 (#96).
- The LXC gets 2048 MB RAM and 1024 MB swap, not Squirrel's 4096 MB, because the host has 3.8 GB in total. Plan default, 2026-12-04 (#96).
- The nightly backup holds a `pg_dump` and a copy of `/etc/tatl`. The data root is left to the vzdump job, because the audio is large. Date: 2026-12-04 (#96, #99).
- The web service also runs with `umask=007`, so the worker can write into folders that the web service creates. Bug found in the first real upload, 2026-12-04 (#148).
- The Claude version pin in `worker.env` has no apk `-r<n>` suffix. The apk pin keeps the full version. Date: 2026-12-04 (#148).
- The app checks for a new version when it becomes visible, gets focus or goes online, at most once a minute, and every 15 minutes while visible. An automatic reload without a click is out of scope. Owner report, 2026-12-07 (#380).
- Install on the host, update in the container. The pasted line on the Proxmox host only installs, and `--update` only says how to update. `update` in the container is the one way to update. The host makes no snapshot: the owner makes one first with `pct snapshot <ctid> <name>` if wanted. This replaces the host update of #507. Owner, 2026-12-26 (#798).
- The console of the container opens as root without a login. Root has a locked password, so nobody could sign in there, and the owner could not run `update`. Proxmox decides who may open the console, and the container has no SSH server. Root keeps the locked password: with an empty one each service user could become root with `su`. Owner, 2026-12-27 (#898).
- An admin, and only an admin, can also update Tatl from the app. Until then the only way was `update` in a console in Proxmox. The command stays. Owner, 2026-12-29 (#924).
- The web host leaves only an empty file, and a root service then runs `update` without an argument. Reason: the web host has no root rights, and no release, address or command may go from the web to root. A broken-into web host can then only start the update to the newest signed release. Date: 2026-12-29 (#924).

## Observability

The backend, collector, scope and signals are in [Observability](../DESIGN.md#observability).

- Grafana dashboards, alert rules, the Grafana stack and the collector are the owner's own work, outside this repository. Owner, 2026-12-06 (#316).
- The PWA reports at most 10 errors per page load and drops reports while offline. It sends no page text, titles or form values. Date: 2026-12-06 (#322).
- The owner first parked the feature at p3. The owner approved the start on 2026-12-07 (#316 to #323).

## Factory process

- The repository is public since 2026-12-05. CI stays on the standard runners, and the local-gate plan is dropped. Owner, 2026-12-05.
- Security findings on the public repository are filed in neutral wording. Owner, 2026-12-05 (#267, #268, #269).
- The CoS tags, pushes and deploys releases without asking. Owner, 2026-12-04 and 2026-12-05.
- The CoS applies plans without asking for dry-run approval. Open design decisions are settled first. Owner, 2026-12-05.
- A feature or epic is closed when all its sub-issues are done. Owner, 2026-12-07.
- Workers do not run live Claude tests, because they have no token. The `claude-live` workflow runs only on `workflow_dispatch`, with a secret limited to `main`. Owner, 2026-12-03 (#73).
- The `[verify.review.policy]` table was removed for factory 0.3.0, with the owner's approval. Date: 2026-12-06.
- Earlier answers stay through every rerun and are not asked again, also when the speakers get names. Owner, 2026-12-17 (#438).
- A save that adds attendees to a Done recording starts the Speakers step when a `Guest-N` label has no name, and a skip leaves the output as it is. Owner, 2026-12-17 (#435).

## Workspace redesign

- The approved design is in `docs/design/redesign/`. It is the reference in "Look and voice". `mockup.html` is the older look. Owner, 2026-12-17 (#458).
- The home list is a to-do list: a tick marks a recording as processed, the Start card replaces the Needs-you button, and selection starts from the row icon. Owner, 2026-12-17 (#449).
- The selection panel (People, Tag, Processed, Download, Delete) replaces the bar and the Add labels dialog. Undo holds back the send. Owner, 2026-12-17 (#460).
- From 1024 px every row opens in the work area, in every state, and a save opens the next recording that needs the owner. Owner, 2026-12-17 (#451).
- The speakers step shows one card per voice, and a name press plays the next voice. Owner, 2026-12-17 (#450).
- The questions show in one column, one open question at a time. "Write the final version" replaces "Skip all". Owner, 2026-12-17 (#452).
- A Done recording is read with tabs (What was said, Word for word, Details), the output, who spoke and Take it with you. Owner, 2026-12-17 (#453).
- The status card shows the work in progress and what went wrong. Owner, 2026-12-17 (#454).
- The add page is one sheet for all files, with a part For all and a row per file. Owner, 2026-12-17 (#455).
- The Word for word tab shows the corrections in the text and drops the corrections table. Owner, 2026-12-17 (#456).
- Settings is one page of cards. Output types are a card of it, with a trial. Owner, 2026-12-17 (#457).
