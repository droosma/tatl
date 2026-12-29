# Tatl: design notes

Status: draft, 2026-12-02. Nothing in this file is decided unless a row says "Decided".
"Proposed" means a starting point for discussion. "Open" means the owner must choose.

## What Tatl is

Tatl is self-hosted software that turns a meeting recording into a clean transcript and an output.
You share a recording from your Android phone to the Tatl PWA. Tatl uploads it, queues the work,
and runs a pipeline: convert, transcribe, correct, write the output, ask questions, finalize.
You answer the clarification questions on the recording page. You then download the results, or save a note to your Obsidian inbox.

Tatl follows the model of Squirrel (`~/vibecode/squirrel`, https://github.com/droosma/squirrel):
a PWA with a share target, a self-hosted web host with GitHub login, and a background worker.

## The problem it removes

The current flow (source: the owner, 2026-12-02):

1. Record on the phone.
2. Upload the file to Teams or Slack.
3. Download it on the PC and delete the message.
4. Copy the file into the `transcription` folder.
5. Run `transcribe <file>` and answer the questions in the terminal.
6. Copy the output into the Obsidian vault.

Tatl replaces steps 2 to 5 with one share action and one web page with questions.

## Prior art: the `transcribe` CLI

Source: `/mnt/d/vibecode/transcription` (`droosma/vibe-transcription`), Python 3.10+.
Read its `README.md` and `HANDOFF.md` before you port any step. Facts below come from its source code.

| Step | Where | What it does |
|------|-------|--------------|
| Convert | `src/transcribe_tool/audio.py` `convert_to_wav` | ffmpeg to 16 kHz, mono, `pcm_s16le` WAV. |
| Transcribe | `src/transcribe_tool/transcriber.py` | Azure AI Speech **fast transcription** REST API, `api-version=2024-11-15`, one multipart POST of the whole file, diarization on, locales `nl-NL,en-US`. Timeout 1800 s. |
| Completeness guard | `transcriber.py` | Fails when the last phrase ends before 85% of the audio duration. Prevents a silent half transcript. |
| Auth to Speech | `transcriber.py` | Key (`Ocp-Apim-Subscription-Key`) or `DefaultAzureCredential` with scope `https://cognitiveservices.azure.com/.default`. Entra auth needs the custom `*.cognitiveservices.azure.com` endpoint, not the regional one. Role: Cognitive Services Speech User or Contributor. |
| Correct | `summarizer.py` `_correct_transcript` | Cheap model returns sparse `L####` line patches. The tool applies them locally, so unchanged text and speaker labels stay as they are. |
| Summarize | `summarizer.py` | Three stages: fact-ledger extraction per chunk, synthesis, audit for omissions and unsupported claims. Prompt: `src/transcribe_tool/prompt.md`. |
| Resume | `summarizer.py` `_pipeline_fingerprint`, `*.steps.json` | Each completed stage is saved. A rerun reuses steps with the same fingerprint (transcript, subject, models, prompts, chunk settings). |
| Questions | `summarizer.py` `extract_clarification_questions` | Only `[MATERIAL]` questions are asked. `[TERM]` (spelling) and `[IDENTITY]` (same person or not) markers. Answers like "unknown" or "weet ik niet" leave the question open. |
| LLM | `summarizer.py` `_get_client` | OpenAI client on `https://api.githubcopilot.com` with the `gh auth token`. |
| Output | `cli.py` | `<audio>.txt` transcript with `[Guest-N]` labels, `<name>_summary.md`. Line coordinates are removed from the saved summary. |

Lessons from its `HANDOFF.md` that Tatl must keep:

- The output is the durable record. The transcript and audio may be deleted later.
- Do not hardcode a glossary from one meeting. The owner removed one. Uncertain names must be asked. (See "Tags and context" for how this relates to per-tag context.)
- Ask only questions that change a decision, action, owner, deadline, dependency or major risk. Low-value garble goes to the transcript quality section.
- A single summary pass loses detail. Keep the multi-stage pipeline.

## Pipeline as a state machine

Decided (owner, 2026-12-04): the recording pipeline is Convert, Transcribe, Correct, Output, Finalize. The code steps are `convert`, `transcribe`, `correct`, `output` and `finalize`. Built (#237 audit): the Speakers step runs between Correct and Output. The chain order is `convert`, `transcribe`, `correct`, `speakers`, `output`, `finalize` (the order of `IPipelineStep` registration in `WorkerServices`). The running state of the Output step is `Writing`.

Decided (#230 audit, matches the code): `PipelineStepCatalog` (`src/Tatl.Core/StepSettings.cs`) is the one list of steps with settings: `correct` (default `haiku`), `speakers` (default `haiku`) and `output` (default `sonnet`). The API (`GET /api/settings/steps`, `PUT /api/settings/steps/{step}`) and the settings page both read that list. Each tenant has an enabled flag and a model per step. A stored row overrides the default. `output` cannot be switched off (`CanSwitchOff`), and every store runs `PipelineStepCatalog.Validate`. The Claude connection (`/api/settings/claude`) holds only the token. The `claude_connections.model` column is dropped.
The transcript chain (`TranscriptChain.Order`, newest first) is `transcript.named.txt` (Speakers), `transcript.corrected.txt` (Correct), `transcript.raw.txt` (Transcribe). A later step reads the newest artifact that exists. So a disabled Correct or Speakers step is skipped and the chain falls back to the next older transcript.
Built (#237 audit): speaker naming.
- The `speakers` step applies only when it is enabled, the recording has attendees and the transcript has `Guest-N` labels (`SpeakersStep.Applies`). Otherwise the runner skips it.
- First run: the worker picks excerpts per label with `Speakers.Pick` (`src/Tatl.Core/Speakers.cs`). That is the one excerpt picker. The Host API uses the same function. One Claude call (model of the `speakers` setting) returns a proposal per label. The step stores `speakers.proposal.json` and then the state becomes `AwaitingSpeakers`.
- Voice sample (decided, owner, 2026-12-17): before the state becomes `AwaitingSpeakers`, the step cuts one clip per label. `AudioClips.SampleLine` picks the line: the longest text among the lines of 3 to 8 s, else the duration nearest to that range, the lowest line on a tie. A missing `audio.wav` or `speech.response.json`, or a failed cut, only logs a warning. `GET /speakers` returns `sample: { line }` per label (null without the response file). Each card starts with a play button. A recording from before this release has no clip: the press cuts it (`POST /clips`).
- `AwaitingSpeakers` is a pause for owner input. The recording page shows one row per voice and one open row (built, #643, `web/lib/recording/speakers.js`). The open voice has its sample, a wave, a quote, one button per attendee plus "Someone else", Claude's reason, "Other parts" and "Ask again". Claude's proposal is a dashed guess ("I think"), not a choice. A press on a name chooses it, stops the sound and opens the next voice without a name; its sample starts when the owner played the sample of the voice before. Under 700 px the page shows one voice at a time. The bar of the voices has Back, "Go on without names" ("No names" on a phone), Next voice (phone) and Save. Save with no choice takes the guesses ("Use the guess"). The wave comes from the peaks of the sample WAV (`web/lib/wave.js`).
- The owner can ask Claude again for one label on chosen lines (`POST /speakers/ask` writes `speakers.ask.json`, the worker answers and clears it). More excerpts come from `GET /speakers/excerpts`. The Host makes no Claude call: it reads and writes artifacts only.
- Save or Skip (`POST /speakers`, `POST /speakers/skip`) writes `speakers.json` (label to name, null keeps the label) and queues the job. The step then applies the map with `Speakers.ApplyNames` and stores `transcript.named.txt`. A saved map is written before the state changes.
- A Done recording can reopen the step (`POST /speakers/reopen`). The saved map and proposals stay. A new named transcript changes the Output fingerprint, so Retry writes the output again (`ChainOutdated`).
- Start on a Done recording (decided, owner, 2026-12-17, #435): `SpeakerStart` (`src/Tatl.Core/Speakers.cs`) is the one rule. `PATCH /api/recordings/{id}` stores the attendees first. It then queues the recording when it is `Done`, the step is enabled, an attendee is left, and the save added an attendee while a `Guest-N` label has no name, or removed or replaced an attendee that `speakers.json` gives to a label. A name of an attendee who is gone counts as no name. No start for other fields, a reorder, an attendee without a label, no `Guest-N` label, or a rename on the Settings page (#352). The host deletes `speakers.proposal.json` (it is for the old attendees) and queues. The worker asks Claude only for the labels without a name and cuts the samples. Convert, Transcribe and Correct keep their valid artifacts. The save answers 200 even when the start races with a job or a delete. The page says "Saved. I look who is who, then I ask you."
- The button "Match speakers" (`speakersCanStart` in the recording view, `POST /speakers/start`) starts the same run for a Done recording whose step never ran, with attendees and a label without a name. After an earlier run the button stays "Match speakers again" (`reopen`). The People part of the selection panel asks `POST /api/recordings/speakers-unknown` (a count over the selected ids) and shows "I will ask who is who in finished recordings with unknown speakers."
- A skip, or a save that changes no name, keeps `speakers.json`. A step that makes no new bytes of `transcript.named.txt` returns `StepResult.Unchanged`: the runner then lets Output and Finalize skip by their fingerprints, and a first named file without a name is not written. The Done recording keeps its output and the mark "Processed". A new output clears the mark.
- Artifacts: `speakers.proposal.json`, `speakers.ask.json` (empty file means no ask), `speakers.json`, `transcript.named.txt`.
- The live Claude test `Speakers_step_reply_parses` (trait `Backend=Claude`) covers the proposal. It runs with `TATL_LIVE_CLAUDE=1`.

`AwaitingAnswers` is a pause between Output and Finalize. This replaces, for now, the 2026-12-03 decision that the output moves to groups.
The later group and profile flow can replace Output and Finalize.

Decided (#158 audit; changed by owner, 2026-12-17, #455): the add page (`web/add.html`) takes one or many files from the file picker, a drop (also on the home page) or the share sheet, and stores them in the outbox. The service worker or the page uploads them in the background. One sheet (`web/lib/add-sheet.js`) holds all files, the files first (#653): a row per file (title, file name, size, state in words with a ring, More, Remove), the switch "Join into one recording", then "For both" or "For all four" (the people, with the six used most, tags and type). The type is one chip for each type; with more than six types it is a select (#769). Under 700 px the sentence "They keep uploading while you do something else." stands above the bar. More on a row holds what differs for that file: people, tags, type, recorded time and language. One file has its title and the people first and no More; what it had of its own moves to the shared fields. The bar with Start ("Start both", "Start all 4") stays in sight on every width, and the fairy waits there. With two or more types none is chosen ("Choose later"); the only type of a tenant is chosen, as the host uses it without asking (#418). `resolve()` (`add-resolve.js`) merges the shared and the own values. Start saves every file, also while files still upload. After a share the page says it caught the files. While the owner drags files over the window, on the add page or the home page, a dashed frame says "Let go. I catch it." and the fairy comes to the half of the pointer (#654). A drag without files shows no frame. The old one-card-per-file form is gone.
Decided (#412; look from #654): while the outbox holds a file that is not uploaded, the header of every page but the add page has one label, for example "2 files, 40%": the number of files left and one percentage weighted by bytes. A press opens a row for each file and a link to the add sheet. The add page shows the rows of its sheet instead, and the header there shows only "Sign in" when the upload needs it. Both uploaders (the page and the service worker) publish progress on the `tatl-upload` BroadcastChannel. When uploads stop the label says why: offline, sign in needed, or not uploaded with a Try again button. The home list reloads each time a file lands. Each file that is not uploaded has a Remove button, under the label and in its add sheet row (#534): it asks in the page, then stops the upload and deletes the outbox record (`web/lib/discard.js`).
`AwaitingDetails` is a state after Convert and before Transcribe. The job waits there until `POST /api/recordings/{id}/confirm` sets `DetailsConfirmed`. Start in the add sheet (Start both or Start all for more files) sends PATCH, then confirm. Save on the recording page does the same while the recording is not transcribed yet (`Uploaded`, `Queued`, `Converting`, `AwaitingDetails`); while the file still uploads, it keeps the values and the confirmation in the outbox (#537).
The 10-minute rule: when the owner does not confirm within 10 minutes of the upload (`UploadSweeper.StaleAfter`), the sweeper confirms the recording and the pipeline goes on with the details it has.
Each state writes its artifact before it moves on. A retry starts at the first state without a valid artifact.
The fingerprint idea from the CLI decides when an artifact is still valid.

```mermaid
stateDiagram-v2
    [*] --> Uploading
    Uploading --> Uploaded: all bytes stored
    Uploaded --> Queued: upload complete
    Queued --> Converting
    Converting --> Transcribing: WAV stored
    Transcribing --> Correcting: raw transcript stored
    Correcting --> AwaitingSpeakers: proposal stored (attendees and Guest labels)
    AwaitingSpeakers --> Queued: owner saves or skips the names
    Correcting --> Writing: transcript.corrected.txt stored
    Writing --> AwaitingType: no type, or the type was deleted
    AwaitingType --> Queued: owner picks a type
    Writing --> AwaitingAnswers: output.draft.md has questions
    Writing --> Finalizing: output.draft.md has no questions
    AwaitingAnswers --> Finalizing: answers.json stored
    Finalizing --> Done: output.md stored
    Converting --> Failed
    Transcribing --> Failed
    Correcting --> Failed
    Writing --> Failed
    Finalizing --> Failed
    Correcting --> BlockedAuth: no token, or Claude rejects it
    Correcting --> BlockedQuota: Claude usage limit
    Writing --> BlockedAuth
    Writing --> BlockedQuota
    Finalizing --> BlockedAuth
    Finalizing --> BlockedQuota
    BlockedAuth --> Queued: owner saves a token, or retry
    BlockedQuota --> Queued: job deferred about 1 hour, or retry
    Failed --> Queued: retry from last good artifact
```

Side requests (Built, #390 audit): work that the owner asks for after Done runs in a second queue, apart from the pipeline jobs. The table `side_requests` (`ISideRequestQueue`, `SideRequestQueue`) holds one row per `(recording, kind, key)`. A second enqueue of a live row (Pending or Leased) is a no-op. `SideRequestWorker` has its own three equal loops (a long trial must not delay a clip). It leases a row for 5 minutes and picks the `ISideRequestHandler` with the same `Kind`. A handler failure stores a reason code on the row (`Failed`). A request never changes the recording state and never queues a pipeline job. The kinds are `html` (key: `HtmlOutput.SourceHash`), `clip` (key: purpose and line, see `ClipKeys`) and `type-try` (key: a new GUID per trial, #448).

Audio clips (Decided, owner, 2026-12-10; built in #391):
- The line-to-phrase map follows `TranscriptFormatter.Format`. A phrase with a line break gives several transcript lines, and each of those lines plays the time range of the whole phrase.
- The clip endpoints (POST and GET) use the same tenant check as the artifacts endpoint. The clip audio is sent with `Cache-Control: no-store`, and the service worker does not cache `/api/`.

Output types (decided, owner, 2026-12-04): the output prompt has two layers. The base layer (`output-base.md`) holds the structure and rules. The type layer is the owner's instructions of one output type (`Meeting` is seeded). `OutputPrompts.Compose` joins them as `base + "## Output type" + type text`. The draft call uses the composed prompt. The audit call uses the fixed audit prompt and gets the same type text in its input under "Output type instructions".
`AwaitingType` is a pause after Correcting. A recording with no type, or with a deleted type, waits there before Output spends any Claude time. Choosing a type queues it again.
The Output step stores the type text as `type.md` before the first Claude call. The recording view sets `outputOutdated` when the SHA-256 of `type.md` differs from that of the current type text (`OutputStep.TypeHash`, the hash that the step fingerprint also uses). Retry then runs Output again.
A type that a recording before Writing or in `AwaitingType` uses cannot be deleted (409). A type that only finished recordings use can be deleted. Those recordings keep their output and show `typeDeleted`.

`BlockedAuth` and `BlockedQuota` are not failures. A usage limit does not count as an attempt: the worker defers the job by one hour (`Worker.QuotaDelay`).
When the owner saves a Claude token, Tatl queues the blocked recordings again (`RequeueForCorrection`).

Parts (Decided, #336): one recording can hold several uploaded files.

- A tus upload names an existing recording in its metadata (`recordingId`, `part` from 2). The host registers the part in `recording_parts` when the upload is created, and marks it stored when the upload ends. Only the owner's recording in `Uploaded` or `AwaitingDetails` accepts a part: 404 for another tenant, 409 in any other state or for a repeated part number.
- `PUT /api/recordings/{id}/parts` with `{"parts":[<numbers>]}` sets the join order. The list must name every stored part once (else 400). An unfinished part that the list leaves out is dropped: the owner removed its file from the outbox (#534). Without a call the order is the upload order.
- The add screen (#337) offers "Join into one recording" for 2 or more files. The first file in the order uploads as a normal tus upload with metadata `join=1`: its recording starts in `AwaitingDetails`, so the first file alone is never queued. The other files upload with `recordingId` and `part` once the first recording exists. Save sends `PUT /parts`, then PATCH and confirm, only when every file is uploaded.
- A recording with an unfinished part is never queued: `QueueUploaded`, `TryMarkQueuedForRetry`, `ConfirmDetails` and the 10-minute sweeper all wait. The last part to finish queues the recording.
- Convert, with parts, runs one ffmpeg call: each part to 16 kHz mono, then the concat filter in order (audio only, PATH-only environment, same demuxer whitelist as a single file). The step fingerprint holds the ordered part hashes, so a new order converts again. The joined WAV must stay within the Fast limits (500 MB, 5 hours), else the recording fails with `audio-too-long`. A single-file recording has no part rows and converts as before.

Joined recordings (Decided, owner, 2026-12-20, #421 interview; built, #491 to #496): the owner selects 2 or more recordings in the home list's selection mode and joins them into one new joined recording. The rule lives in Tatl.Core (#491): `JoinPlan` decides eligibility and builds the joined recording's details, `IRecordingJoins` is the store port, `JoinManifest` is the `join.json` model. Owner decisions:

1. Result: glue the parts' `audio.wav` together and run the whole pipeline again (not a combination of existing transcripts, not a folder only).
2. List: hide the parts. Filters and search match only the joined recording. The joined view lists the parts.
3. Details: no confirm step. Attendees and tags are the union over the parts (first spelling kept, order of first appearance). `RecordedAt` is the earliest part's date. Title and locales come from the first part. `TypeId` is set only when every part has the same one; otherwise the pipeline stops at `AwaitingType` as usual. Parts are ordered by `RecordedAt`, then by `UploadedAt`.
4. Parts after a join: the joined recording keeps its own copy of the audio. Deleting the joined recording un-joins it. A part stays openable, editable and deletable, and changes to it never touch the joined recording.
5. Eligibility (`JoinPlan.Check`): 2 or more distinct recordings. A list that holds the same recording more than once is refused as `TooFew`. Every part has `audio.wav` with data and is not in `Uploaded`, `Queued` or `Converting`. No part is itself a joined recording or a part of one (one level only). Total audio is 5 h at most and the joined WAV at most 500 MB; 500 MB binds first, at about 4.55 h, so a join over it is `TooLong` before Convert can fail with `audio-too-long` (`JoinPlan.MaxDuration` and `JoinPlan.MaxBytes`; Convert checks the joined WAV with the same `JoinPlan.Exceeds`).
6. The "Join into one recording" switch on the add screen (#336, #337) stays as it is.
7. Speaker names: the joined recording proposes names from the parts by time overlap, takes the majority per label, falls back to the Claude proposal, and the owner still confirms on the speakers card (#494).

In the list (#495), Join sits in the selection panel. It sends at once and has no Undo, because deleting the joined recording un-joins it. A refused join keeps the selection and says why. A joined row shows the number of its parts.

The recording page of a joined recording lists its parts with a link to each (#496, `web/lib/recording/joined.js`). The page of a part links to its joined recording.

- `POST /api/recordings/join` with `{"ids":[<recording ids>]}` creates the joined recording and queues it: 201 with `{id}`. An id that is not a recording of the caller gives 404. A refused join gives 400 with the reason `too-few`, `not-converted`, `nested` or `too-long`. A join that fails halfway is removed.
- `GET /api/recordings` leaves out the parts and gives a joined row `parts`, their count. `GET /api/recordings/{id}` gives a joined recording `parts` (`id`, `title`, `recordedAt`, `state`) and a part `joinedInto` (`id`, `title`).

The relation lives in a new table `recording_joins (joined_id, part_id, position)`; `Recording` stays as it is, so no positional record change ripples through the code. The join endpoint copies each part's `audio.wav` into the new recording as `original.N.wav` and registers it as a `RecordingPart`, so Convert runs unchanged, and writes `join.json` (part id, number, offset ms, duration ms) for the speaker match. Authorization is on the tenant `(provider, userId)` only; every part must belong to the caller's tenant. The join adds no new pipeline step. Built (#494): the Speakers step takes names from the parts by time overlap (`JoinNames` in Tatl.Pipeline) before its Claude call and asks Claude only for the other labels. A part speaker without a usable name competes with the names in the overlap; when it has the most overlap, the label goes to Claude. Only an attendee of the joined recording is proposed.

Lease and retry rules (slice 1 code, `PostgresJobQueue` and `Worker`):

- One live job (Pending or Leased) per recording. A second enqueue is a no-op.
- A worker leases a job for 30 minutes and renews it every 5 minutes. Each lease counts as an attempt. Three attempts at most.
- A step error fails the job and the recording at once, with a reason code. Only an expired lease gives another attempt.
- A job whose lease expired after the third attempt fails for good with reason `internal`, and so does its recording.
- A worker that stops (shutdown) hands the job back as Pending. That attempt does not count.
- Retry works from `Failed`, from a running or `Queued` state with no live job, and from `Done` with an outdated transcript. A retry resets the attempts. The step fingerprints still skip valid artifacts.

| Artifact | Made by | Reuse rule |
|----------|---------|------------|
| Original audio | Upload | Kept until the owner deletes it (retention: open). |
| `original.<n>.<ext>` | Upload of part N (N from 2) | An extra part of one recording. The first upload is part 1 and keeps `original.<ext>`. Delete removes every part. |
| `join.json` | The join endpoint (#493) | The ordered parts of a joined recording: `{parts:[{recordingId, number, offsetMs, durationMs}]}` (`JoinManifest` in Tatl.Core). Written once at the join, for the speaker name match by time overlap (#494). The joined recording runs the normal pipeline on its own copied audio. Deleted with the joined recording, which un-joins it. |
| `speakers.join.json` | Speakers, on a joined recording | The hashes of the parts' `speakers.json` files that the proposal was made from. A change makes the proposal stale while the owner has not saved the names. |
| `audio.wav` | Converting | Valid while the hash of the original (or the ordered hashes of all parts) is the same. Can be deleted after Transcribing to save disk. |
| `transcript.raw.txt` | Transcribing | Valid for the same audio hash and locales. This is the expensive Azure call. Never redo it without need. |
| `correct.state.json` | Correcting | Holds the finished chunks. Valid for the same fingerprint: raw transcript hash, model, prompt version and chunk settings. A rerun after a stop or a usage limit skips the finished chunks. A damaged or outdated file is discarded. |
| `transcript.corrections.json` | Correcting | The sparse fixes (`changes`) and the skipped line numbers. Written before `transcript.corrected.txt`. Same fingerprint rule. |
| `transcript.edits.json` | The host, on an owner edit of a correction line | Owner input: `{rawSha256, edits:{<line>:{after?, revert?, checked?, changed?, correctionChanged?}}}`. Valid only while `rawSha256` is the hash of `transcript.raw.txt`; a new raw transcript discards it. One text action per line (the latest `after` or `revert`). `checked` holds the heard texts of the possible errors that the owner handled on the line (at most 20 of at most 200 characters, matched without case; at the limit, checks that the current draft no longer names are dropped); earlier checks stay, also when a new draft names the same doubt again. `changed` is the part of `checked` that the owner answered with new words (the text differed from the line before the request), and `correctionChanged` says that the owner typed new words for Claude's correction (an `after` that answers no doubt; a `putBack` request clears it; a revert clears both). A checked doubt is `changed` when it is in `changed`, else `kept`; in an edit without `changed` (written before it was stored) it is `changed` when `after` no longer has the heard words; a keep, and the delete of an edit that holds only checks, write only this file, so the output does not become outdated. An edit with `after` and no `checked` makes every doubt of the line `changed`. Deleting the edit of a line removes all of it. Written before `transcript.corrected.txt`. |
| `transcript.corrected.txt` | Correcting, and the host on an owner edit | The raw transcript with Claude's fixes applied, then the valid owner edits (`CorrectedText.Build`: raw, then `changes`, then edits). A rerun of Correct keeps the edits. The host rebuilds it, and `transcript.named.txt` when `speakers.json` exists, without a Claude call; the edit API refuses while a job runs. The last artifact of the recording pipeline. Written last, so its presence means the step is done. Same fingerprint rule. |
| `clip.speakers.<line>.wav` | Side request `clip` (`ClipHandler`), on an owner press. Exception: `SpeakersStep` cuts the one voice sample per Guest label before `AwaitingSpeakers` | A 16 kHz mono WAV of one transcript line, cut from `audio.wav` with 1 s of padding. Decided (owner, 2026-12-17): only the voice sample of each label is cut ahead of time. All other clips are cut on a press. Deleted when the owner saves or skips the speaker map. A later press cuts it again. |
| `clip.corrections.<line>.wav` | Side request `clip` (`ClipHandler`), on an owner press | Same as the speaker clip, for a correction line. Deleted when the recording reaches `Done`. |
| `clip.transcript.<line>.wav` | Side request `clip` (`ClipHandler`), on an owner press, in any state that has `audio.wav` and `speech.response.json` (#447) | Same as the speaker clip, for any transcript line. A cache: the 50 newest per recording stay, the cut of a new one deletes the older ones. Deleted when a new transcript is written, because the line numbers can change. Stays when the recording reaches `Done`. |
| `trial.key`, `trial.instructions.md`, `trial.output.md` | `POST /api/types/try` (key and instructions), side request `type-try` (`TypeTryHandler`, output) (#448) | A trial of type text on a Done recording: the draft only, no audit, no questions. Stored ledgers of `output.state.json` are reused as they are, also when their fingerprint differs (a trial shows the form, not the facts). Only when there are none, they are made in memory. The whole trial has one time limit of 4 minutes, under the 5 minute lease: it ends as Failed with `claude-unavailable`. One trial per owner: a new `POST` deletes the `trial.` artifacts of the old one, on any recording. `GET /api/types/try` finds it by a scan for `trial.key`. Never read as the output; the recording, its state and its step records stay as they were. Deleted with the recording. |
| `output.state.json` | Writing | Holds the finished stages (ledgers, draft, audit). Valid for the same fingerprint: corrected transcript hash and output model. A rerun after a stop or a usage limit skips the finished stages. |
| `output.draft.md` | Writing | The audited draft, with its Clarification Questions section and line coordinates. Same fingerprint rule. Written last, so its presence means the step is done. |
| `answers.json` | The host, on the answers post | Owner input. It holds the SHA-256 of the one draft that `Items` answers, and `Pairs`: the durable, merged list of every question and answer of the recording, unknown answers too (newest wins; skipped questions never enter). Finalize integrates `Items` of the present draft only. The Output step gives `Pairs` to the draft and audit calls as owner-confirmed data and drops equal questions. A file without `Pairs` counts its `Items`. A rerun never discards the file. |
| `output.md` | Finalizing | The final output, in the CLI format, without line coordinates. Valid for the same draft, answers and output model. The last artifact of the recording pipeline. |
| `output.edited.json` | The host, on an owner save (`PUT /api/recordings/{id}/output`, #565) | Owner input: `{sourceSha256, text}`. Valid only while `sourceSha256` is the hash of the present `output.md` (or legacy `summary.md`); a new output makes it invalid. Deleted by `DELETE /api/recordings/{id}/output/edit` and with the recording. |

Notes:

- A new artifact must be in `ExportFormat.Includes` or be left out of the export on purpose (see "Export and import"). The test `Every_artifact_constant_is_included_or_left_out_on_purpose` holds this.
- "Improve transcription" and "Output" must be replaceable per owner (prompts, models). A prompt change invalidates only the steps after it.
- A rerun of one step from the task page is useful when you tweak a prompt. Proposed: a "rerun from here" action per state.
- Fast transcription accepts files up to about 5 hours and 500 MB (source: CLI `transcriber.py` comment, Standard S0). 16 kHz mono 16-bit WAV is about 1.9 MB per minute (computed: 16000 × 2 bytes × 60 s), so about 4.55 hours fits in 500 MB.
- Decided (owner, 2026-12-02): keep the WAV conversion. The owner's experience is that the transcription needs WAV.

## Capture: PWA and share target

Proposed, based on Squirrel's PWA.

- Web App Manifest `share_target` with `method: "POST"`, `enctype: "multipart/form-data"` and a `files` entry that accepts `audio/*`. Squirrel's share target takes text only, so this part is new.
- The service worker takes the shared file, stores it in IndexedDB, and uploads it in the background. A recording can be large (the sample `Oplevering Kozijnen 261022_140822.m4a` is about 80 MB), so the upload must survive a lost connection. Decided (owner, 2026-12-02): chunked upload with resume, with the tus protocol.
- After the share, a form shows the metadata. You can save it later; the upload does not wait for it.

### Metadata

| Field | Source | Notes |
|-------|--------|-------|
| Recorded at | Parsed from the file name, editable | Seen patterns: `Name yyMMdd_HHmmss.m4a` (`Oplevering Kozijnen 261022_140822.m4a`), `20 Oct at 13-39.m4a`. Fallback: file `lastModified`, then upload time. |
| Title / subject | File name without the time stamp, editable | Passed to the summary as `--subject` is today. |
| Attendees | Manual entry | Helps the model map `[Guest-N]` to names. Proposed: suggest names that you used before for the same tag. |
| Tags | Manual entry | For example `vertimart`. Selects context for correction and output. |
| Language | Default `nl-NL,en-US` | Same default as the CLI. |

## Home list filters

Decided (#217 audit, matches the code in `web/lib/list-filter.js`): the home list filters and sorts in the browser. The server returns the full list and has no filter parameters.

- **Decided (owner, #617, #630):** from 1024 px the work area opens by itself after the first load of the list: the newest recording that needs the owner, else the newest finished one that is not processed, else the calm text (`firstToOpen` in `web/lib/walk.js`). It takes no focus. `?open=<id>` wins while that recording is in the list. A live update or a later load never replaces the open recording. Escape empties the work area and writes `open=none`, so a reload keeps it empty until the owner chooses. Start goes into the recording that opened by itself, as long as the owner did nothing in it, and puts the focus on its first question or field. Below 1024 px nothing opens by itself.
- Status groups: `needs` (AwaitingAnswers, AwaitingType, AwaitingDetails, AwaitingSpeakers, BlockedAuth), `paused` (BlockedQuota: Tatl goes on by itself, so it does not need the owner; owner, #617), `working` (every other state, also an unknown one), `done` (Done, not processed), `processed` (Done with a processed mark) and `failed` (Failed). `statusGroup(record)` in `list-filter.js` is the only place that maps a record to a group.
- Decided (owner, 2026-12-17, #449): the owner marks a Done recording as processed with the tick of the row, and in the read view (Processed button, also in the bar of What was said on a phone; a processed recording shows "Back to open" instead, #639). Processed goes back to the list, which says so and offers Undo for 8 s. The mark is the nullable column `processed_at`, set only by `PATCH /api/recordings/{id}` with `{"processed": true|false}` (409 when not Done). It is not a `RecordingState`. A processed row is muted. A row shows its state in words, not in a chip. `SetState` clears the mark when it sets `Done`. Tatl never sets it.
- Match rule: status is any-of. Tags and attendees are all-of and ignore case.
- Sort: `recorded` (newest first, default), `recorded-asc`, `uploaded` and `title`.
- URL format: `/?status=needs&status=failed&tag=vertimart&attendee=Ann&sort=title`. Each filter value repeats its key. The default sort is not written. An unknown status or sort is dropped. The page updates the URL with `history.replaceState`, so a reload or a shared link keeps the filters.
- Live updates: a state message changes the row in memory and draws the list again with the same query, so a row can enter or leave the filtered list.
- Decided (owner, 2026-12-17; #445; look from #631): the four filters Open, Needs you, Processed and All stand above the list as text tabs, with the "More filters" button (an icon with a badge that counts the panel filters) at the right. No `status` means Open (everything that is not processed). The tab All writes `status=all`. `status=open` also works. `status=needs` in an old link no longer includes the paused recordings; `status=paused` shows them. All other older status values keep their meaning. The search field writes `q=<text>` and filters while the owner types, on title, attendees and tags, without case or accents. It works together with the tabs and the filters. The text rules live in `list-filter.js` too.
- Header search (#631): under 700 px the header holds the wordmark, a search button and the profile. The field opens in the header, stays while it has the focus or text, and Escape empties and closes it. **Add** is a 56 px button at the bottom right and hides while the owner selects. From 1024 px the field starts at the left edge of the work area (in a window wider than about 2000 px it follows the wordmark).
- Filter panel (#632; replaces the drawer of 2026-12-17): from 1024 px the panel stands beside the list without a dark sheet, so the list stays readable while it changes. Below 1024 px it is a sheet from the bottom, 85% high, that keeps the focus inside. Period, People, Tags, Status and Sort are in it. People, tags and status are chips with counts; a checked chip has a tint and a check. A status that no recording has does not show, unless it filters the list. The foot shows "Show N recordings" with the live count, or "Nothing matches". Clear all empties the panel and keeps the search and the tab. Escape and a press outside close it; Escape and the close buttons give the focus back.
- Layout: from 1024 px (`WIDE` in `work-pane.js`) the list column (about 400 px) and the work area stand side by side. Below 1024 px there is one column.
- A list without rows (#634): an empty list shows one centered block with a seat for the fairy, "Nothing to tattle yet.", the only **Add recordings** button (at the bottom on a phone) and the file types, without search, filters or work area. It shows only after an answer of the server, never while the list loads. A search or a filter without a result says so and offers Clear all; with no search and no panel filter, an Open tab with nothing left says "All told. Nothing left to read." A list that did not load says "The recordings did not load. I try again.", offers **Try now** and tries again by itself after 9 s.
- Decided (owner, 2026-12-17, #451): from 1024 px every row opens in the work area, in every state (`web/lib/work-pane.js` is only the frame; the content is the recording view of `recording-view.js`). After a save the next recording that needs the owner opens. Start walks the ones that need the owner. "Processed, next one" walks the finished ones. Unsaved text asks first. On a phone a row opens `recording.html`, which also opens the next one after a save. Save on the details form of `recording.html` returns to the list, which shows the toast (owner, 2026-12-20, #499); in the work area it stays. Text typed while a Save is at the server stays unsaved in the form (#608): the page then does not leave, and `recording.html` asks before it goes. While a Save of a recording on the server runs, a second Save does nothing, and the form counts as unsaved until the write is answered.
- Decided (owner, 2026-12-17, #449, #460; look from #633): selection starts from the row marker. While rows are selected, the head of the list shows "N selected", Select all and close, and one bar at the bottom of the list has People, Tag, Processed, Join, Download and Delete, each with an icon and a word. Processed and Download show a number when they work for only some of the selected rows. People, Tag and Delete open a part above the bar, at most 60% of the height, and the list scrolls so the selected rows stay in sight. A selected row has a tint. The open row has a line at its left, and no tint while the owner selects. The fairy is at home during a selection. People, Tag and Delete wait for the toast through `defer()`: nothing is sent while Undo is possible, and `pagehide` sends with `keepalive`. Processed and Join send at once. The selection is a set of ids that survives a redraw. `keepShown` drops ids the filter hides. After a partial failure of People, Tag, Processed or Delete only the failed recordings stay selected. Code: `web/lib/bulk.js`, `web/lib/bulk-panel.js`.

## Home list date groups

Decided (owner, 2026-12-05; code in `web/lib/date-groups.js`): the home list shows the recordings in date groups. The browser decides the group, in the local time zone. The server does no grouping.

- Groups, in this order: `today`, `this-week`, `last-week`, `this-month`, `last-month`, then one group per month of this year (`month-YYYY-MM`), then one group per year (`year-YYYY`). The first group that fits wins, so a recording is in one group only. There is no Yesterday group. A group with no rows is hidden. A date after now is in `today`.
- The week is the ISO week (Monday start). Early in a month, This week and Last week can hold days of the month before.
- Group date: `recordedAt ?? uploadedAt`. With sort "Newest uploaded", the groups use `uploadedAt`. `listDate` in `date-groups.js` is the one place that picks it. The groups, the sort, the period filter and the needs-you order all call it.
- Order: newest on top, in the groups and inside each group. Sort "Oldest recorded" reverses the groups and the rows. Sort "Title A to Z" has no groups. A period filter also removes the groups.
- Labels: `Today`, `This week`, `Last week`, `This month`, `Last month`, the month name (`October`) or the year (`2025`).
- Span: the dates that the group covers, clipped by the groups before it and never after today. Today: `Thu 17 Dec`. This week: Monday to yesterday (`14 to 16 Dec`, empty on a Monday). Last week: Monday to Sunday, clipped. This month: the 1st to the day before the first day that an earlier group covers. Last month: the month name when the whole month is in it, else the clipped range (`1 to 22 Nov`). Month and year groups have no span.
- Row date (#629): today shows the time (`11:02`). This week and last week show weekday and time (`Wed 14:08`). Other groups of this year show the date without the time (`Thu 22 Oct`). Earlier years add the year and drop the weekday (`10 Dec 2025`). Yesterday shows the word "Yesterday". The browser language sets the order of day and month (#660). A flat list (sort by title, or a period filter) shows date and time.
- Row (#629): a marker with its own shape and color per state (`marker` in `web/lib/row-text.js`), the title, and one second line that never wraps: date, then the state in words and, on a finished row that is not processed, the people (`rowLine`). Tags are muted text at the right of that line and drop out first. A failed row names the problem (`short` of each entry of `REASONS` in `web/lib/status.js`). With a mouse, the pointer or keyboard focus on a row turns the marker into a checkbox and shows Mark processed (finished rows) and a grey trash button in their own space. On touch a swipe shows these buttons. The list is one Tab stop: the arrow keys go from row to row. From 1024 px a skip link leads past the list to the open recording.
- The page draws the groups again at local midnight (`msToNextDay`), so Today does not go stale.
- Period filter URL format: `?period=2026-12-17` (day), `?period=2026-w50` (ISO week, ISO week-year) and `?period=2026-m12` (month). `isoWeek` gives the week.
- Start strip (replaces the Start card of #449; owner, #617, #628): a strip of 56 px in the ask tint with "3 need you" (`statusGroup(record) === 'needs'`, so a paused recording does not count) and Start. With nobody to ask it gives way to the line "Nothing to ask.", and a link names a failed recording: one opens it, several show the Failed filter (`calmLine`). Start opens the first one, newest to oldest by `recordedAt ?? uploadedAt` (`needsOrder`), and walks on after each save. The fairy sits left of Start (on a phone at the left end of the strip) while somebody needs the owner, nothing is selected and nothing is open in the work area.
- Delete: the trash button of a row (grey, red under the pointer). It always asks first, in place of the row ("Delete for good?"). A recording in any state can be deleted, also one that is still working (since #280).

## Tags and context (Obsidian vault)

The owner keeps notes in an Obsidian vault. A tag such as a customer name (`vertimart`) can select context
from that vault: names of people, systems and terms. The correction step uses it to fix misheard words.
Later, the Output step can use it too, and agentic actions can follow instructions stored per tag.

Decided (owner, 2026-12-03): context correction is a later, separate stage. It is not part of the base Correcting step.
Its input is the base-corrected transcript (`transcript.corrected.txt`). Fixes that it records are owner-approved per tag.

Tension with the CLI lesson: the owner removed a hardcoded glossary because one meeting's answers must not leak into the next.
A per-tag glossary is different: the owner curates it on purpose for one customer. Proposed rule:
tag context is a hint for the correction model, and a low-confidence match still becomes a `[TERM]` question.

Decided (owner, 2026-12-26, #818): the vault is in OneDrive, not in Git. Tatl does not write in the vault. It puts notes
in an inbox (see "Obsidian inbox").

How Tatl reads the vault stays open. Reading is a later step with its own permission.

| Option | Notes |
|--------|-------|
| Tatl reads the vault in OneDrive through Microsoft Graph. | Works with a headless server. Needs a permission that is wider than the one of the inbox. |
| The owner uploads or pastes context per tag in Tatl. | Simplest. The context lives in Tatl, not in the vault. |
| Obsidian Local REST API plugin. | Needs the PC with Obsidian to be on. Bad fit for a server. |
| Obsidian Sync. | No public API known. Unverified. |

## Obsidian inbox

A finished recording can go as one note to an inbox in the OneDrive of the person. Built (#818). The vault needs work, so
Tatl must not write in it. Another app of the owner takes the notes from the inbox, and files, links and enriches them.
Tatl only delivers.

**Decided (owner, 2026-12-26):**

- There is one inbox for each person, and always the same one. One recording gives one note.
- There is no choice of a folder for each note, and no suggestion from tags. The person can set where the inbox is, inside
  the folder of Tatl (#833).
- The person presses a button. Tatl saves nothing by itself.
- The button reads **Save to OneDrive** and shows only with a connection. Without one, the recording page has no button
  and no link, and a recording that was saved earlier keeps its line. Settings, Connections is the place to connect
  (owner, #906).
- Reading the vault to improve the texts is a later step with its own permission.

Out of scope: saving by itself, saving many at once, the full transcript in the note, attachments, reading the vault,
other clouds, and OneDrive for a work account.

### Permission and sign-in

- The permission is `Files.ReadWrite.AppFolder`, with `offline_access` so that the person signs in once.
- No wider permission: Tatl only delivers. With this one, Tatl can use only its own folder and cannot see the rest of the
  OneDrive. A fault or a stolen token in Tatl cannot reach the vault. The price: the inbox must be the folder of Tatl or
  inside it. The person can move the folder of Tatl in OneDrive, also into the vault, and Tatl still finds it.
- The sign-in uses a device code. A Tatl at home has its own address, so there is no fixed return address to register at
  Microsoft. Only personal Microsoft accounts can sign in. The app at Microsoft is a public client without a secret.
- The client id is not a secret. It is the setting `OneDrive:ClientId`. Without it there is no card and no button.
  Registration: [`deploy/proxmox/README.md`](deploy/proxmox/README.md), "OneDrive".
- The connection is per person. The refresh token is stored with Data Protection (purpose `Tatl.OneDriveToken.v1`, per
  tenant). The access token stays in memory. No token is in a log, an answer or an export. The host makes the calls to
  Microsoft, not the worker.
- When Microsoft ends the sign-in, the connection is marked. Settings and the recording page ask for a new sign-in.
- Disconnect forgets the connection. The notes stay in OneDrive.

### The folder

`PUT /api/settings/onedrive/folder` takes a path inside the folder of Tatl, for example `Meetings/Inbox`: at most 4
folders and 200 characters, and no name that OneDrive refuses (`InboxFolder`). Empty, the default, is the folder of Tatl
itself. The card takes a `\` as `/`. Tatl makes the folder at Microsoft before it stores the choice. It keeps the id of the folder, so a folder that the
person moved still gets the notes, also outside the folder of Tatl while Microsoft lets Tatl reach it. When Tatl cannot
reach it by that id, the next note that is new makes the folder again at its path inside the folder of Tatl. A changed
folder is for new notes: the notes that are there do not move.

### The note

`POST /api/recordings/{id}/inbox` saves a recording in `Done` (`TatlOneDrive`, `InboxNote`). One save at a time runs for
each recording. The name is the download name, `<date> - <title> - <type>.md`, at most 200 characters, with `_vti_`
written as `-vti-`. In the name, `#`, `^`, `[`, `]` and `|` become `-`, so that Obsidian can link to the note. The note is UTF-8 with LF line endings: properties for Obsidian, then the current text
(`CurrentOutput`) without a change.

```
---
title: "Weekly sync"
date: 2026-12-16
type: "Meeting"
people: ["John", "Duncan"]
tags: ["vertimart"]
source: "https://tatl.example.com/recording.html?id=<recording id>"
tatl_id: "<recording id>"
---
```

- `date` is the recorded date, else the upload date. Text values are quoted. `type`, `people` and `tags` are left out when
  empty. The title keeps its own spelling.
- In a tag, each character other than a letter, a number, `_`, `-` and `/` becomes `-`. Several `-` in a row become one,
  and `-` at the start and the end goes away. A tag of numbers only gets `_` in front. A tag that is then empty is left
  out, and two tags that become equal give one. The tags in Tatl do not change. Decided (Chief of Staff, #870).
- `source` comes from the first host name of `AllowedHosts`, never from a request header. Without such a name, the save
  gives 409 `no-address`.

### A note that changed or moved

The other app can change, move, rename or delete a note at any time. That is normal and not an error. Tatl keeps the id
and the version of each note that it wrote (table `inbox_notes`).

| At the next save | Tatl |
|---|---|
| The note did not change | replaces it where it is |
| The version of the note differs, and the text is the text that Tatl wants to write | keeps that note and writes nothing |
| The version of the note differs, and the text too | writes a new note and says that the earlier one changed |
| The note is gone or out of reach | writes a new note and says that the earlier one was gone |
| A file that Tatl did not write has the name | keeps that file. Microsoft gives the new note another name |

The answer of a write can be lost: the network, a 5xx, a stop of the host or a database error. Before each write, Tatl
stores what it sends (the hash, the name, the folder of a new note) in the row of the recording. At the next save it reads
that note, by name or by id, and compares its text (#869). When it is equal, Tatl takes that note as its own, then saves as
in the table. A new note can have a number after its name, so Tatl also reads the numbered names, up to 10. The text comes
from a download address that Microsoft gives; Tatl follows it over HTTPS only, without a token, and keeps it out of the
logs and the spans.

A note that changed is never overwritten. The view of a recording has `inbox` (`name`, `date`, `changed`); `changed` is
true when the note would now be different, and the button reads "Save again". The delete of a recording and the clear of a
person remove the rows in Tatl, not the notes in OneDrive.

## Clarification questions

- When the pipeline reaches AwaitingAnswers, the recording page shows only the questions, each with the nearby transcript lines (as the CLI does). Decided (owner, 2026-12-17, #452): one column with one open question. A chip, "I don't know" or typed text answers it, and a press on a ready answer opens the next. The heading counts the questions that are left (built, #644). A play button plays the line from the `clip.transcript` clip and hides on 409. Code: `web/lib/recording/questions.js`.
- Each question has fixed lines in the draft: `Changes:` (material only), `Question:`, `Why:`, `Lines:`, and `Options:` for the ready answers. A question that yes or no can answer must have them: the words for yes and no in the transcript language first (#555). Every action, decision or deadline that the draft marks as unclear or as needing confirmation gets one `[MATERIAL]` question; an answer replaces the warning in the output, an open question keeps it (#558). Finding out or confirming an owner, deadline or decision is not an action of its own, unless a named person promised it; Finalize removes such a row when an answer settles the point (#609). `GET /questions` returns `text`, `why`, `kind`, `changes`, `lines` and `context` (one line around each cited line). An old free-text item returns the whole item as `text`, `why` null and the L-numbers as `lines`. Answers and Finalize still use the raw item text.
- You can answer some, all or none. An empty answer or "unknown" keeps the question open, as in the CLI.
- Question rules (#559, `OutputText`): the section heading is `Clarification Questions` at level 1 to 4 or as a bold line, with an optional number before it and colon after it. A marker may have a list sign, a number or bold around it. A marked block outside the section, for example under a translated heading, is also a question. Finalize writes each open question as the question and its reason, without marker, field names, `Lines` or line labels.
- "Write the final version" replaces "Skip all" (owner, 2026-12-17, #452). Before the first answer the button reads "Write it without answers" and is not filled (#644). With no answers, Finalize keeps the draft as it is.
- After the answers, the page shows how they go into the text (#645, see "The stage" under "Output").
- Finalize integrates the answers of one draft. Earlier pairs go to a new draft through the Output step (see `answers.json` in the artifact table).
- Proposed: a Web Push notification when questions are ready. Not in the first version.

## Output

- `output.md`: the output in the CLI format, without line coordinates. Built. Recordings finished before the rename only have `summary.md` and `summary.draft.md`. These legacy names are still read and the URL stays `output.md`.
- **Decided (owner, 2026-12-23, #565):** the owner can keep their own version of the final text (`output.edited.json`). `output.md` never changes.
  - `CurrentOutput` is the one rule for the text to show: the owner's version when it belongs to the present `output.md`, else `output.md`, else the legacy `summary.md`. The output view, the download, the zip and the web page use it. Raw HTML stays off in the output view.
  - `PUT /api/recordings/{id}/output` takes `{text, baseVersion}`: 409 when `baseVersion` is not the present version or the recording is not `Done`, 400 for an empty text or more than 1 MB. LF line endings. `DELETE /api/recordings/{id}/output/edit` goes back to the text of Tatl. The record has `outputEdited` and `outputVersion` (the SHA-256 of the shown text).
  - A run that can replace the owner's version needs an explicit yes: `POST /retry`, `/speakers/start` and `/speakers/reopen` give 409 with the reason `output-edited` unless `?replaceEdits=true` is given. A save of attendees starts no Speakers run while the owner's version exists.
  - The web page: Edit beside Copy opens one Markdown field. Every action that writes the text again asks first and then sends `replaceEdits=true`. The automatic update after corrections does not start while the owner's version exists or the field is open (#566). The text is edited at its own place (#640): the field has the width, size and letters of the text, with the marks of Markdown in quiet ink, and tabs and side dim. Save and Cancel take the place of the actions in the title row, which stays in sight; on a phone they are in the bar, above the keyboard. Cancel with changes asks first. The fairy waits at the left of Save.
  - **Decided (owner, 2026-12-24, #666):** when Save finds that the text changed on another device (409), the page reads the record and then `output.md` again, and a notice above the field says "The text changed meanwhile", shows the lines that differ from the opened text (at most 3 out and 3 in, then "and N more"; `web/lib/text-changes.js`) and offers three ways on. **Save mine** sends the `PUT` with the version that the notice shows, so a newer change gives the notice again. **Take the other one** puts the other text in the field; Undo in the toast, which stays while the field is open, gives the typed text back; after more than one take, each further Undo gives back an earlier text, so none is lost. **Copy mine** copies the typed text. When the recording is not `Done` or the read fails, the page keeps the message "The text changed meanwhile. Copy your text, then reload." with only Copy mine. The same text on both sides closes the field as a save does. No merge, and no server change.
  - Not in scope: a history of versions, a merge of the owner's version into a new text.
- Download name: `<date> - <title> - <type>.md` (`OutputFileName.Of`), for example `2026-12-05 - Weekly sync - Meeting.md`.
- HTML output (Decided, owner, 2026-12-10; built in #385): next to `output.md`, the owner can get the output as one self-contained HTML page.
  - Claude writes it from the current output (`output.md`, or the owner's version) only when the owner presses a button (side request `html`). It is not part of the pipeline.
  - It is stored as `output.html` and is valid for `HtmlOutput.SourceHash`, the hash of the prompt and the current output.
  - It has a wide layout (main column `max-width: 70rem`).
  - The transcript can steer Claude, so the page can contain script. Tatl serves it only as a download (`Content-Disposition: attachment`, `nosniff`), never as a page on its own origin. The page has a CSP meta tag (`HtmlOutput.Csp`), and the download response sends the same policy plus `sandbox`.
  - The request uses the `output` step model.
  - A fixed template replaces Claude only if it always renders any output correctly.
- Status line: an output type has an optional status line (80 characters at most). The recording view returns it as `writingLine` while the state is `Writing`. Without one it reads `Writing <type name>`. The seeded `Meeting` type has "Summarizing".
- Delivery: download, copy to the clipboard, and save as a note to the Obsidian inbox (see "Obsidian inbox").
- Transcript with names: built as `transcript.named.txt` (the corrected transcript with `Guest-N` labels mapped to names, #237 audit). The file name `transcript.md` is not used. The recording page labels the downloads "Web page", "Markdown", "Transcript with names" (`transcript.named.txt`), "Transcript, corrected" (`transcript.corrected.txt`) and "Transcript, as I heard it" (`transcript.raw.txt`). A link shows only when its file exists.
- **Decided (owner, 2026-12-17, #453):** the read view. A Done recording shows, in the recording view (`web/lib/recording/read.js`, in the work area from 1024 px and on `recording.html`; `?open=<id>` in the URL): Copy, Edit and "Processed, next one", three tabs (What was said, Word for word, Details), the formatted output, a side with who spoke (a play button per named speaker, Change who is who), the tags and Take it with you. The side drops under the text when the view is narrower than 820 px. Before Done there is no What was said tab and no output: with a transcript the view has the tabs Word for word and Details, without one it shows the transcript and details parts flat. Under 700 px the bar at the bottom holds the actions of the tab that shows (#639, `ctx.bar` in `recording-view.js`): Copy, Edit and Processed on What was said (Save and Cancel while the field is open), the answers of the open possible error and the update bar on Word for word, Save on Details when it shows. The server renders the output: `GET /api/recordings/{id}/output-view` returns an HTML fragment (`no-store`, 404 without an output). Markdig with raw HTML off, pipe tables and task lists, no Claude call. Links allow `http`, `https` and `mailto` only, open in a new tab with `noopener noreferrer`. Images show as their alt text. Headings start at `h3`. The page puts the fragment in one element with `innerHTML`, and the CSP stays `default-src 'self'`.
- **Decided (owner, 2026-12-23, #561 to #564; replaces #456):** the owner works through the possible errors one by one, and an answer is never asked twice. Tatl remembers for each possible error whether the owner changed or kept it (#561, built: the server only). Built (#562): the Word for word tab (`web/lib/recording/corrections.js`, `word-list.js`) opens with a numbered list with the filters "Not sure", "Corrected" and "Whole transcript". Built (#563): the filter "Whole transcript" shows the best transcript as lines with play, speaker and text, with the marks and numbers of the lists (from `wordItems`). A press on a mark shows the buttons of the list under the line. Find does not search the crossed out words.
  - Built (#647): the owner answers the list row by row. One row is open, with the buttons Use, Keep and "Type it" (keys 1 to 3; the arrow keys go to the next open row). An answer opens the next row, and an answered row is one line with Undo. Under 700 px the buttons are in the bar. The tab shows the number of open possible errors.
  - Built (#564): the output is written again by itself after the owner's corrections. On a `Done` recording a bar at the bottom of the tab counts the lines that the owner changed since the last start and has "Update the text now". The page sends `POST /retry` (with `keepalive`, so it survives a leave) when the last possible error is handled, and once when the owner leaves the recording or closes the page. It starts only when the record says `outputOutdated`, never for kept words alone, and not while a word field has text that is not saved. A start that waits for such a field follows when the field closes. A leave or a press of the button while a save runs sends the start after the save. A page that closes during a save sends it at once. The host can refuse that start, and then the notice stays. When an earlier change already made the output outdated, the host can handle the start first and refuse the save; the owner does not see that, because the page is gone, and that last change is lost. A refused start shows "I could not start. Try again.". The notice with "Write output again" stays for every other cause, and when the page was closed without a start. Not in scope: a start by the server after a quiet time, a partial update of the text.
- **The stage** (Decided, owner, #617; replaces #454; built, #642, #645, #646; `web/lib/recording/status.js`): while work runs the state has no frame. One line shows the five steps: Listen, Write it down, Correct, Who is who, Write it up (`STEP_NAMES`; `output` and `finalize` are both "Write it up"). Under 700 px the names give way to one line such as "3 of 5 · Correct". Under the line are her line (`writingLine` in `Writing`) and "You can leave. I keep working." An upload from this device shows its percentage. A screen reader hears the start, each change of step and the end.
  - With a transcript, the Word for word tab opens under the stage while the work runs.
  - In `Writing` and `Finalizing` a picture of the coming text stands under the stage (`writing.js`): the headings of the type with grey lines, never words of the text. It repeats at most three times. After answers, each answer is a label that she carries to a line. With reduced motion the picture is still.
  - When the recording gets ready while it is open, the page reads the output first. The steps turn mint and fold away, and she says "All told." beside the title for 4 seconds. Any input ends this. A first look at a finished recording is a still page.
- **Notices** (built, #638, #641):
  - `Failed`, `BlockedAuth` and `BlockedQuota` show one notice: what is wrong and the way out. The filled button is the one that helps: "Accept it as it is" (cut off transcript), "Open Settings", "Add recordings" or "Try again". `BlockedQuota` has no filled button. A failure with the file still there says "Your recording is safe." A second Azure call asks first.
  - A Done recording shows one line per reason above the text, each with a button (`readNotices` in `read.js`): the language changed, there is no output, the text is older than the last change (only the first of these three), the type is deleted, the owner edited the text, the web page failed.
- **Above the content** (`status.js`): `AwaitingType` shows its question without a frame. `AwaitingDetails` shows a small card with the state above the tabs. `AwaitingAnswers`, `AwaitingSpeakers` and a Done recording show nothing there: the questions, the voices or the text are the page.
- **Decided (owner, 2026-12-17, #454; changed by #648):** `AwaitingType` asks "What should I write?" with one row per type (name and first line of its instructions) and the button "Start with <type>". The only type is chosen already.
- **Details form** (built, #648): Title, Type, People, Tags, Recorded and Language in one form. Save shows when something changed. A recording in `AwaitingDetails` opens this tab and always shows "Save and start".
- Front matter: only the note for the Obsidian inbox has properties (Decided, 2026-12-26; see "Obsidian inbox"). `output.md` and the downloads have none.

## Settings page

**Decided (owner, #617), built (#655):** `web/settings.html` shows one section at a time: Connections, How carefully I work, What I write, People, Tags, Export and import, and for an admin Users and Version (`SECTIONS` in `web/lib/settings-sections.js`). Version (#928) shows the release, a newer one and the update to it (`web/lib/settings-version.js`, `GET` and `POST /api/update`). The list is at the left. A row has a mark when its section needs the owner: a Speech or Claude connection is missing or failed its test, the OneDrive sign-in broke, the Claude token expires soon, somebody asks for access, or a newer release is there. Under 700 px the list is the page, each row with its present value, and a section opens with Back. The section is in the address (`#people`) and is built when it opens the first time. Leaving it with unsaved text asks first. A card keeps its stored text in `defaultValue`; that is how unsaved text is seen. `users.html` is this frame with Users selected (#658).

| Section | Shows |
|---|---|
| Connections (#656) | One card for Azure Speech ("My ears.") and one for Claude ("My voice."): the host and the last four characters of the secret, the expiry date of the Claude token, the state with a shape and words, Test and Replace. A connection that is not set shows its form. A saved change is tested at once. With a client id there is a third card, OneDrive (#824, #834): connect with a code, the account, the place of the inbox with Change, and Disconnect. It has no Test. |
| How carefully I work (#656) | One row for each step: Correct, Who is who, Write it up. A step that can be off has a switch. The model is Quick (`haiku`), Careful (`sonnet`), Thorough (`opus`) or Other, which takes a model name. |
| What I write (#657) | The list of types with the first line of their instructions, and "Add a type". One editor at a time, at `#types/<id>` or `#types/new`, so that Back closes it: Name, "What should be in it?", "What I say while I write" and "Try it". The bar has Save when something changed, "Make a copy" and Delete, which asks in place. Leaving a changed type asks "Leave without saving?". |
| People, Tags (#656) | Each value as a chip with its count, and a filter. One chosen chip opens Rename (Merge when the name exists) and Remove. Two chosen chips offer to make them one. The form opens under the row of chips. |
| Export and import (#804, #805) | The Export card and the Import card. See "Export and import". |
| Users | See "Login". |
| Version (#928), admin only | The release that runs, and a newer one with "What is new" and "Update now". The button asks once. The page then shows how far the update is and how it ends. A server that cannot update itself says so. |

**Decided (owner, 2026-12-17, #457).** `types.html` only redirects to `/settings.html#types`, and Settings guards the login. Delete of a connection sits in its Replace form. "Try it" on an output type writes a finished recording with the text in the field, saved or not (`POST /api/types/try`, side request `type-try`). The trial runs on the server, so leaving the page does not stop it.

**Decided (owner, 2026-12-22, #540).** A connection test runs on a press and after a change, never on a schedule. The host stores the request (`POST /api/settings/speech/test` and `.../claude/test`; the client asks for it), the worker runs it with the saved connection, and the settings GET calls show the result in `test`. Saving or deleting a connection removes its result. Only a reason code is stored, never a key, a token or a service reply.

## Export and import

A person can take all their own data out of Tatl as one zip, and add such a zip to this or another Tatl. Built (#799).
Code: `ExportFormat` (Core), `TatlExport` and `TatlImport` (Host), `IImportStore` (`PostgresImport`), and
`web/lib/settings-data.js`. The profile menu has **Export and import**, which opens the section `data` of Settings
(`/settings.html#data`) with one card for each.

### Owner decisions

Decided (owner, 2026-12-26):

- An export is for one person. It holds only the data of the signed-in person.
- It is one zip with a folder `settings` and a folder `items`.
- Each item has its own folder with a small JSON file and the files of the recording.
- The Speech key and the Claude token are not in it.

### Layout of the zip

`GET /api/export` gives `Tatl export <yyyy-MM-dd>.zip` (the date in UTC):

```
tatl-export.json                  format, version of Tatl, date, number of recordings and types
settings/types.json               output types
settings/steps.json               "How carefully I work": the switches and the models
settings/speech.json              the Speech address, never the key
items/2026-12-16 John overleg (1a2b3c4d)/
    original.m4a, transcript.raw.txt, output.md, ...    the files of the recording
    recording.json                                      details, state, type, parts, steps, joined from, files
```

- The folder name is the date, the title (60 characters at most) and the first 8 characters of the id. It is for people
  only, and it is unique in the zip. `recording.json` holds the id.
- Each JSON file has `format` (now 1). Tatl refuses a higher format and ignores fields that it does not know.
- `recording.json` gives the size and the SHA-256 of each file. It is the last entry of its folder, and
  `tatl-export.json` is the last entry of the zip.
- The export is written while it is read: no temporary file and no whole file in memory. Audio is not compressed. The
  zip uses Zip64 when it needs it.
- A recording that is deleted during the export is left out. A recording that is being worked on goes with the files
  that it has.
- A failure halfway cuts the connection, so the browser shows a failed download and not a zip that looks complete.
- One export at a time runs for a person. A second one gets 409 `export-running`.
- `GET /api/export/size` gives `{recordings, bytes}` for the card.

### Which files go along

`ExportFormat.Includes(name)` is the one rule, for the export and for the import. It takes the known artifact names,
`original.<ext>`, `original.<n>.<ext>` and `audio.wav`. It leaves out the clip caches (`clip.*`), a trial of a type
(`trial.*`) and temporary files.

Also not in the zip: the Claude token and the Speech key, sessions, the user and the role, the OneDrive connection with
its folder, and the record of a note that was saved to the Obsidian inbox.

### Rules of the import

The page sends the zip with a resumable (tus) upload to `/api/import/upload`. It goes to the folder `.imports` under the
data root. The host then reads it in the background. `GET /api/import` gives the phase (`uploading`, `reading`, `done`
or `refused`), the counts, the items that it could not read, the Speech address of the file, and whether the Speech key
and the Claude token are missing. `DELETE /api/import` stops the import: what is added stays.

**Only adds.** An import never changes or deletes a recording, a type or a setting of the person that exists. The one
change is an untouched seeded type (see **Types**). The same file again adds no recording and no type a second time. The signed-in person is the owner of all that is added. Nothing in the file sets
an owner, a job, a lease or a path.

**Ids.** A recording keeps the id of the file when that id is free. When this person has it, it is "already there" and
nothing changes. When another person has it, the recording gets a new id that follows from the person and the id of the
file, so a second import finds it again. The answer says nothing about the other person. A joined recording is linked to
its parts with the new ids, and `join.json` gets them too.

**Joins.** A join hides its parts, so an import links a joined recording only when this import added the joined
recording and every one of its parts. When one of them was there already, or is missing, there is no link and no
problem in the result. So a second import that brings a missing part does not link it, and an old file does not bring
back a join that the person removed. The state file keeps the ids that the import added, so the rule holds after a
restart.

**Types.** A type with the same name and the same instructions is the type that exists. The same name with other
instructions is added as `<name> (imported)`, then `<name> (imported 2)`. The type ids of the recordings follow. A type
over the limits of `OutputTypeValidator` is not added.

A type that Tatl made itself is not something of the person while nobody edited it (name, instructions and status line
equal the present text of the seed) and no recording uses it. When the file has a type with the same name, that type
takes the text of the file and keeps its id. So a new Tatl keeps one Meeting type, and a new recording gets it by itself.

**Step settings.** A setting is written only when the person never saved that step.

**Speech address.** It is shown, so that the person can copy it. It is not saved.

**States.** `Done`, `Failed`, `BlockedAuth` and each `Awaiting...` state stay. Each other state becomes `Queued` with a
job, or `Uploaded` without a job when a part is not uploaded, and loses its failure reason. The step records go with the
recording, so a step with a valid artifact does not run again.

**The file is untrusted.** Before the first write the host reads the whole zip. It refuses the file for a name that it
does not know, a bad path, a duplicate entry, a link, content that does not agree with the zip, no `tatl-export.json`, a
newer format, a JSON file over 5 MB, or a title, locale, tag or attendee over the limits of the normal endpoints. A
refused file leaves no zip behind.

**One bad item** (damaged details, a missing file, a wrong hash, a value that Tatl does not take) is not added and leaves
no files. The other items are added.

**Interruptions.** The state is a file next to the zip. After a restart of the host the import goes on without doubles.
The zip must leave `Import:DiskReserveBytes` (1 GiB) free. A full disk refuses the import, and what is added stays. An
upload that is not finished expires after `Uploads:Expiration` (24 hours). After three tries without progress the import
is refused as `failed`. One import at a time exists for a person, and the host reads one zip at a time. Clear data of a
person stops the import first.

### Out of scope

An export of all people by an admin, a password on the file, scheduled exports, an export of selected recordings, other
formats, and a sync between two Tatls.

## Setup in the browser

A new Tatl is set up in the browser. Built (#808). The install on the Proxmox host asks only what the host needs:
container id, storage, network and backup job. It ends with a link for the home network,
`http://<address>:8080/setup#key=...`. The browser asks the rest in four steps: the public address and the proxy,
GitHub, "does it arrive", and the sign-in. Nobody looks up a numeric id. Code: `src/Tatl.Host/Setup/`,
`web/setup.html`, `web/lib/setup-page.js`; the user steps are in
[`deploy/proxmox/README.md`](deploy/proxmox/README.md), "Setup in the browser".

**Decided (owner, 2026-12-26):**

- The setup is in the browser. The model is the setup of FreeRange: the key, the gate, the check at GitHub and the
  ticket for the first sign-in.
- A key opens the setup. It is invalid when the setup is done.
- Tatl itself refuses direct visits after the setup.

Out of scope: other sign-in providers, a certificate or a proxy made by Tatl, a change of the address or of GitHub
without a new setup, and steps for Speech and Claude (they are in Settings).

### When the setup is open

All of these must be true (`SetupMode`):

- `Setup:Enabled=true`. The installer writes it when it got no host name, proxy address or GitHub app.
- No `Auth:GitHub:ClientId` comes from the environment.
- The database does not say that the setup is done.

A state that cannot be read keeps the setup closed. So an install with an env file never shows the setup, also with
an empty user table, and its behavior does not change.

While the setup is open, only a direct visit with the key can set up Tatl. A direct visit to a page goes to
`/setup`. `/health`, the setup addresses and the files of the setup page answer. Every other address answers 503
"setup not finished", and so does a visit through a proxy, with these exceptions: `/health`, the probe code that is
waiting, and the sign-in of the setup from the saved proxy.

### What a direct visit is

`SetupGate.IsDirect`, all of these:

- The other side has a private, link-local or loopback address.
- It is not the proxy.
- The request has no `Forwarded`, `X-Real-IP`, `X-Forwarded-*` or `X-Original-*` header.
- The `Host` is `localhost` or an address of this machine.

### The key

- 80 random bits, 16 characters in groups of four, without 0, O, 1 and I.
- The database holds only its SHA-256 hash, and the compare takes constant time.
- It works until the setup is done, or for 24 hours. A new key (`tatl-setup`) ends the old one.
- It is in the part of the link after `#`, which the browser does not send. The page takes it out of the address bar.
- `POST /setup/unlock` gives a cookie for it: `HttpOnly`, `SameSite=Strict`, path `/setup`, 1 hour. The cookie
  belongs to the epoch of the key, so a new key ends it.
- Five wrong keys from one address lock that address for 1 minute, then 2, and so on up to 1 hour.

### The steps

`GET /setup/state` says which step is next. The steps go in order, and a changed earlier step opens the later ones
again. All need the setup cookie, apart from the probe code address and the sign-in address.

| Step | Calls | Check |
|---|---|---|
| Address | `PUT /setup/address` | `https` and a host name; the proxy is a private IPv4 address or loopback, not the address of the visitor |
| GitHub | `PUT /setup/github` | Tatl trades a false code at GitHub. GitHub out of reach is a warning, not an error |
| Does it arrive? | `POST /setup/probe`, then the browser calls `https://<host>/setup/probe/<code>` | The call comes from the proxy, with `https` and the public name. The code works once, for 2 minutes |
| Sign in | `POST /setup/finish`, `POST /setup/ticket`, `POST /setup/signin` | See "The ticket" |

The running host uses the stored values only after a restart. So `finish` stops the host and the service manager
starts it again (in Development the person does that).

### The ticket

`POST /setup/ticket` gives a ticket for one sign-in and, apart from it, the address `https://<host>/setup/signin`.
The page posts a form with the field `ticket` to that address, and `POST /setup/signin` starts the GitHub sign-in with
303. So the ticket is in no address, and an access log of the proxy does not hold it (#890). A `GET` there is refused.
The ticket works once, for 10 minutes, in the epoch of the key. The host keeps it in memory, and it travels in the
protected state of the sign-in, not in the callback address.

The form comes from the home address, so it needs two exceptions:

- While the setup is open, the Origin check takes this one `POST` only with the `Origin` of the setup page at an address
  of this machine. Every other change still needs the own origin.
- The policy of the setup page has `form-action` for the saved public address and `https://github.com`. A browser checks
  the redirect of a form against that list too. The page has `Referrer-Policy: strict-origin-when-cross-origin`, because
  with `same-origin` the browser sends `Origin: null`. The page loads again when the public address changes.

When the sign-in comes back with a good ticket, the person becomes an active admin (`github:<numeric id>`) and the
setup is done, in one transaction. A sign-in without a ticket while the setup is open makes nobody anything. A
cancelled or failed sign-in goes back to the setup page with the reason. After `tatl-setup` on a Tatl that is set
up, the person who signs in becomes an admin; other people and their data do not change.

### How direct visits are refused

After the setup the key, the cookies and the tickets are dead and `/setup` is a 404. Direct visits are refused in
one of two ways:

| Install | Refused by |
|---|---|
| With an env file (the five variables) | The firewall of the container: only the nginx address reaches the app port |
| Set up in the browser | Tatl: only the saved proxy and loopback get an answer, every other visit gets an empty 403 |

The firewall of an install that is set up in the browser lets every private IPv4 address in, because the installer
does not know the proxy. The `Host` must then be the public name, `localhost` or `127.0.0.1`.

### Settings in the database

| Setting (`server_settings`) | Value |
|---|---|
| `AllowedHosts` | The public host name; the host adds `localhost` and `127.0.0.1` |
| `ForwardedHeaders:KnownProxies:0` | The address of the proxy |
| `Auth:GitHub:ClientId` | The client id of the GitHub app |
| `Auth:GitHub:ClientSecret` | The client secret, protected with Data Protection (purpose `Tatl.ServerSetting.v1`) |
| `Setup:GitHubSaved`, `Setup:ProbeArrived` | How far the setup is |

The table `setup_state` holds the hash of the key, its end time, the epoch and the time that the setup was done. The
host reads the settings at the start, under the same names as in the configuration. A value of the environment wins.
A secret that does not decrypt is left out, and the log names the setting, not the value.

## Identity, tenancy and Azure access

### Login

**Decided (Squirrel pattern, D26 and D35).** GitHub OAuth login: the app does OAuth itself, a persistent cookie session, and authorization on the immutable GitHub numeric id (`github:<id>`), never on the user name.

**Decided (owner, 2026-12-23, #567).** Tatl keeps the list of people who may enter:

1. The list is in the database. On an existing server the first start copies the setting `Auth:AllowedUsers`; the first entry becomes admin, the others user. After that the setting has no effect. A Tatl that is set up in the browser gets its first admin from the sign-in at the end of the setup (see "Setup in the browser").
2. There is always at least one admin who can sign in. The server enforces it.
3. Remove blocks the person at once and keeps the data; the person stays in the list, greyed out, and can be let in again. Clear data deletes recordings, settings and saved keys after a question; then the person leaves the list.
4. An admin never sees the recordings of another user.
5. Ask for access: one request for each person. "Do not add" is remembered: the same person gives no new badge. An admin can still add that person by user name.
6. The picture comes from GitHub through the server, so that a browser never contacts GitHub for it.

The table `users` has one row per `(provider, user_id)`: the GitHub login name and display name (for display only), the role (`User` or `Admin`), the status (`Active`, `Blocked`, `Requested` or `Declined`) and the creation time. Only `Active` may enter.

Policies (`TatlAuth.cs`): `Allowed` needs an active user, `Admin` an active admin, `SignedIn` only a login cookie. Without a login the answer is 401, with a login that does not pass it is 403.

| Endpoint | Policy | Does |
|---|---|---|
| `GET /api/me` | `Allowed` | The caller's identity and role |
| `GET /api/users` | `Admin` | The people (active or blocked) |
| `POST /api/users` | `Admin` | Adds a person by GitHub user name |
| `PATCH /api/users/{provider}/{userId}` | `Admin` | Changes the role or the status |
| `DELETE /api/users/{provider}/{userId}/data` | `Admin` | Clears a blocked person |
| `GET`, `POST /api/access-request` | `SignedIn` | The caller's own request (5 calls a minute) |
| `GET /api/access-requests` | `Admin` | The open requests |
| `POST /api/access-requests/{provider}/{userId}` | `Admin` | `{"add": true}` adds the person, `false` declines |
| `GET /api/update` | `Admin` | The release that runs, a newer one, and how an update goes (`TatlUpdate.cs`) |
| `POST /api/update` | `Admin` | Asks the server to update: 202, 409 `update-running` or `already-current`, 503 `not-supported` or `not-started` |
| `GET /api/avatars/github/{userId}` | `Allowed` | The GitHub picture |

Built (#569): the host decides access from the stored users (`UserAccess`), not from the setting. `Auth:AllowedUsers` only fills a table without active or blocked people (first entry admin). Access requests do not count, so a request that comes first cannot keep the listed people out (audit #578). The host reads the users again every 5 seconds. A database that cannot be read lets nobody in.
Built (#570): an admin manages the people (users with the status active or blocked) through `/api/users` (`TatlUsers.cs`).
`POST {login}` finds the numeric id at GitHub (one call without a token, accounts of the type User only) and adds the person as user; a blocked, requested or declined row becomes active. 201, 200 for a row that exists, 404 `not-found`, 503 `github-unavailable`.
`PATCH /api/users/{provider}/{userId}` takes `{role: "user"|"admin"}` or `{status: "active"|"blocked"}`; the last active admin gives 409 `last-admin`. A change applies before the answer.
Built (#571): `DELETE /api/users/{provider}/{userId}/data` (`UserDataCleaner.cs`) deletes all data of a blocked person, else 409 `not-blocked`. Order: unfinished uploads, recordings one by one (rows, then folder), all other rows of the tenant, the tenant folder, and the user row last. A clear that stops can run again. While a clear runs, nothing gives that person access (#611): the clear, `PATCH` with `status: active`, `POST /api/users` and the accept of an access request enter `PersonActions` for the person, and who cannot enter changes nothing and gets 409: `clearing` when a clear runs (also for a second clear), `busy` when the action that runs gives access. `PersonActions` is in the memory of the host: one host process serves the API, and a restart ends the clear as well. A new table with `provider` and `user_id` must be added to `PostgresUserData`; a test fails otherwise. No copy to download and no scheduled clean-up.
Built (#573): `GET /api/avatars/github/{userId}` serves the GitHub picture from Tatl's own address (`TatlAvatars`), so the browser does not contact GitHub. A person with access gets their own picture; an admin also gets those of active and blocked users and of open access requests; every other case and every GitHub failure is 404. The host keeps at most 200 pictures in memory for 24 hours, and a failure for 10 minutes.
Built (#572): a person without access asks for it with `POST /api/access-request`. The host takes the identity and the names from the login cookie, never from the request body. At most 50 requests are open (`503 too-many`). A declined person gets the same answer as one who waits (`asked`).
Built (#576): the no access view has "Ask for access" (`startAccessRequest` in `web/lib/gate.js`). GET `/api/access-request` gives `blocked` for a blocked person (it gave `none` in #572), so that the view shows no button.
Built (#574, #658): the Users page of an admin (`web/users.html`, `web/lib/users-page.js`) is also the section Users of Settings. It has these parts:

- "Asks for access", only when somebody asks: Add and "Do not add" for each request.
- "Add a person", by GitHub user name.
- "Can come in": the picture, the name, the login when it differs, and the role. A menu per row has Make admin or Make user, and Remove. The last active admin has no menu and reads "The last admin stays."
- "Removed": "Let in again" and "Clear data", which asks in place.

The request calls are in `web/lib/access.js`; a `tatl:access` event keeps the page and the badge of the profile menu in step. A person who is not an admin goes to the home page. The profile menu links to the page for an admin.
Built (#575, #652): the profile menu (`web/lib/profile-menu.js`) has the GitHub picture, the name and the role, then the open access requests, then Users, Settings and Sign out. For an admin the picture has a badge with the number of requests, and each request has Add and "Do not add". The menu reads `/api/me`, and for an admin `/api/access-requests`, when the page opens, when the menu opens and when the window gets the focus, at most once a minute. A read that fails shows no badge and no error.

Built (#659): the sign-in show and the no access view (`web/lib/gate.js`, `web/css/signin.css`). Both are a night sky with a horizon, also in the light theme. They have their own fairy, not the one of `light.js`.

- **Sign in:** "I heard everything.", an example of two spoken lines with "Decided:" and "To do:", and **Sign in with GitHub**. The show takes about 4 s: the fairy comes in, passes over the words, which light up, and lands at the button. The text and the button work from the first frame, and the pointer or the focus on the button ends the show. The show runs once in a tab, so a return from GitHub gets no second one. With reduced motion all is lit and she sits at the button. Under 700 px the button is at the bottom.
- **No access:** "You are not on the list yet", **Ask for access** and Sign out. After the press the title is "I asked": she takes a note off the page, comes back and waits in silver. "Try again" lets an added person in, else it says "Not yet. Nobody has answered." A blocked person has only Sign out.

### Tenancy

Proposed: one tenant per GitHub user. Each user owns their recordings, prompts, tags, tag context, vault connection and Azure connection.
Shared tenants (a team) are not in scope now.

### Azure AI Foundry identity

Decided (owner, 2026-12-02): start with option B (per-user key, stored encrypted). Option C can follow later.
Decided (owner, 2026-12-03): option A is a Data Protection purpose per tenant. Tatl encrypts each tenant's secrets with a purpose string
and the tenant id (`TenantProtector`, purposes `Tatl.SpeechKey.v2`, `Tatl.ClaudeToken.v1` and `Tatl.OneDriveToken.v1`). Option B, a host that cannot decrypt the secrets, is not built. The deployment target is closed (see "Hosting and stack").
Note: the table below names the Speech auth options A, B and C. The two "option A" and "option B" in this paragraph are about secret storage.

The CLI uses `DefaultAzureCredential` on the PC (`az login`). A self-hosted server has no managed identity, and each user has their own Foundry resource. Options (open):

| Option | How | Notes |
|--------|-----|-------|
| A. One app identity for Tatl | Tatl has one Entra service principal (certificate, or a federated credential). Each user gives that principal the Speech User role on their own resource and enters the endpoint in Tatl. | No secrets per user. Works only for resources in tenants that can grant a role to the principal (multi-tenant app registration for other tenants). |
| B. Per-user API key | The user pastes the Speech key and endpoint. Tatl stores it encrypted. | Simplest. A key is a long-lived secret. The CLI already supports key auth. |
| C. Per-user Entra sign-in (delegated) | The user connects an Entra account in Tatl. Tatl keeps a refresh token and calls Speech as that user. | Matches "use my identity" most closely. Needs a multi-tenant app registration and refresh-token storage. Unverified: whether the Speech API accepts delegated user tokens for fast transcription. |

### LLM provider

Decided (owner, 2026-12-02): Claude Code on the server, as Squirrel's worker does. This replaces the GitHub Copilot API of the CLI.
Azure AI Foundry is then used for Speech only.

Copy these Squirrel decisions (Squirrel DESIGN.md):

- D12: the unmodified Claude Code CLI with a `claude setup-token` token in `CLAUDE_CODE_OAUTH_TOKEN`. Pin the CLI version. Do not use `--bare`, because bare mode does not read the OAuth token.
- D20, D52: an auth failure gives the state `blocked-auth`, a usage limit gives `blocked-quota`. A usage limit does not count as a failed attempt. Record the token expiry date (one year).
- D21, D46: `claude -p` with the input on stdin, in a new empty folder, with a fixed system prompt, no tools, no settings files, no MCP servers, `--output-format json` and a JSON schema where the step has structured output. Treat the transcript as untrusted input: anyone in the meeting can say text that looks like an instruction.
- D54: only the worker service user can read the token.

Tatl-specific points:

- **Token per tenant.** Squirrel's reading of the terms (Squirrel DESIGN.md, "Claude subscription terms") depends on "your own token, at ordinary individual volume". With more than one user, each tenant must connect their own token. Tatl must never run one user's job with another user's token. This is a reading of the docs, not a ruling from Anthropic.
- **The CLI's "talking to the AI" feature.** The current prompt detects instructions that participants say to the AI. Keep it as text in the output. It must not give the model tools or actions.
- **Model per tenant.** Decided (owner, 2026-12-03): the token and the model are per tenant, saved on the settings page. The default is `haiku`. The Correcting step uses that model. The prompt is fixed for now (`CorrectStep.SystemPrompt`, the CLI prompt word for word). A per-owner prompt is later.
- **Model per step.** The CLI uses a cheap model for correction and a strong one for the summary. Decided (owner, 2026-12-04): the models are per tenant and per step, in the step settings (`correct` default `haiku`, `output` default `sonnet`). Output and Finalize use the `output` model. A disabled Correct step is skipped, and Output reads the newest transcript (`TranscriptChain`). The worker setting `Pipeline:SummaryModel` no longer exists.
- **Two differences from the CLI.** Tatl does not continue a truncated reply: a cut-off reply fails the step with `claude-failed`. A failed integration of the answers also fails the step. The CLI keeps going in both cases.
- **Agentic actions later.** See "AI actions". Claude proposes actions; Tatl code executes them. So the Claude calls keep "no tools".

Decided (owner, 2026-12-02): reuse Squirrel's Claude Code handler code (`ClaudeCodeHeadless`) and its tests, not a new implementation.

## AI actions (later version)

Decided (owner, 2026-12-02): an AI action never runs without a permission step, and a separate step checks whether an action is dangerous.
The rest of this section is proposed.

```mermaid
flowchart LR
    s[Output + tag instructions] --> p[Propose: claude -p, no tools, JSON schema]
    p --> r[Rules: action type allowed? target in scope?]
    r -->|no| x[Rejected, shown on task page]
    r -->|yes| d[Danger check: second claude -p, no tools]
    d --> a{Owner approves on task page}
    a -->|yes| e[Execute: Tatl code, fixed action types]
    a -->|no| x
```

- **Propose.** Claude returns a list of actions as JSON, for example "add a task to note X" or "create note Y". Claude has no tools, so it cannot act itself.
- **Rules first.** Deterministic code checks each action against a fixed list of action types and the tenant's scope (for example: only inside the vault, only in folders the tag allows). This is the main fence.
- **Danger check.** A second, separate Claude call rates each action: can it be undone, does it delete or overwrite, does it leave Tatl (mail, chat, an external API), does it touch data outside the tag. It sees only the action and its target, not the transcript, so meeting text cannot steer it directly. The check can only raise the approval level, never lower it. The transcript can contain injected text, so this check is the second fence, not the only one.
- **Approve.** The task page shows each action with its rating and a diff of what changes. You approve or reject each one.
- **Execute.** Tatl code runs only approved actions, of the fixed types, and logs each one. Proposed: each vault change can be undone. How is open, because the vault is in OneDrive, not in Git.
- **Auto-approve.** Open. Possible later: auto-approve one action type per tenant when the danger check rates it safe and the change can be undone. Delete, overwrite and outward-facing actions always need approval.

## Observability

Decided (owner, 2026-12-06). Built in #317 to #322. Audited in #323.
- Backend: a Grafana stack (Prometheus/Mimir, Loki, Tempo) in its own LXC. The owner sets it up by hand, with the collector. It is not part of this repository.
- Collector: one gateway collector in that LXC. Tatl host and worker export OTLP straight to it. No sidecar in the Tatl LXC now. A sidecar can become an installer option later.
- Scope: health, usage, pipeline steps, external calls, client.

Setup:
- Host and worker use the OpenTelemetry .NET SDK and export OTLP (`src/Tatl.Adapters/TatlTelemetryExtensions.cs`). Built-in instrumentation: HttpClient, runtime, Npgsql. Custom: the `Tatl` meter and activity source (`TatlTelemetry`).
- Config uses the standard `OTEL_*` environment variables. The Proxmox installer writes them (`deploy/proxmox/README.md`). No endpoint means telemetry is off: no provider exists.
- Titles, file names, attendees, tags, transcripts, prompts and Claude error text never go into metric labels or span attributes. Recording ids go only into logs and span attributes, never into metric labels. Identity is only `(provider, userId)`.
- Names follow `tatl.<area>.<name>`. Units are UCUM: `s`, `By`, `1`, or a `{annotation}` for a count. `USD` is the one currency code. A test lists every instrument and checks name and unit (`TelemetryCatalogTests`). Label names are checked against a forbidden list (`MeterCapture`).

Signals (labels in brackets; every label has a fixed set of values):
- Pipeline: `tatl.step.duration` (s) [step, outcome, reason]; `tatl.job.lease_expired` ({lease}); `tatl.job.attempts` ({attempt}); `tatl.queue.pending` ({job}); `tatl.queue.oldest_pending_age` (s); `tatl.recordings.stuck` ({recording}); `tatl.artifacts.bytes` (By).
- Claude: `tatl.claude.duration` (s) [step, model, result] (a connection test has the step `connection-test`); `tatl.claude.tokens` ({token}) [type]; `tatl.claude.cost_usd` (USD) [step, model].
- Speech: `tatl.speech.duration` (s) [result]; `tatl.speech.audio_seconds` (s); `tatl.speech.errors` ({error}) [reason].
- Usage: `tatl.recordings.created` ({recording}) [source]; `tatl.recordings.done` ({recording}) [output_type]; `tatl.recordings.deleted` ({recording}); `tatl.recordings.retried` ({recording}); `tatl.audio.seconds` (s); `tatl.details.auto_confirmed` ({recording}); `tatl.questions.asked` ({question}) [kind]; `tatl.questions.answered` ({question}) [result]; `tatl.questions.skip_all` ({recording}); `tatl.speakers.labels` ({speaker}) [result]; `tatl.speakers.ask_again` ({speaker}); `tatl.state.duration` (s) [state]; `tatl.recording.time_to_done` (s).
- Health: `tatl.health.db` (1); `tatl.health.worker` (1); `tatl.health.worker.heartbeat_age` (s).
- Client: `tatl.client.errors` ({error}) [kind]; `tatl.client.sessions` ({session}) [version].
- Spans: `tatl.step`, with attributes `tatl.step`, `tatl.recording.id`, `tatl.outcome`, `tatl.reason`.
- Built-in: HTTP server and client, .NET runtime and Npgsql metrics and traces.

Not built: host metrics, log files and Postgres server metrics (they need a sidecar), and a sidecar installer option.

## Hosting and stack

Decided (owner, 2026-12-02): .NET host and worker, port the pipeline to .NET. Same stack as Squirrel.

Squirrel's stack: .NET 10 ASP.NET Core host, plain-JS PWA, Postgres, worker, Proxmox Alpine LXC installer with signed releases.
The existing pipeline is Python. Options:

The decision to reuse Squirrel's Claude Code handler makes the worker .NET. What is left: how much of the Python pipeline to port.

| Option | Notes |
|--------|-------|
| .NET host and worker, port the pipeline to .NET | One stack with Squirrel. Shared patterns for auth, PWA updates, installer. Porting work. |
| .NET host, Python worker that reuses `transcribe_tool` | Reuses tested pipeline code. Two runtimes to package. |
| All Python (for example FastAPI) | Direct reuse. Loses Squirrel's host code. |

ffmpeg must be on the server in all options.

Decided (owner, 2026-12-04): the deployment target is a Proxmox Alpine LXC, as Squirrel. See [`deploy/proxmox/README.md`](deploy/proxmox/README.md) (feature `dep`).

Decided (owner, 2026-12-21, #507): install with one pasted line on the Proxmox host. The host script downloads the newest release itself from the public repository and checks it; the release workflow signs every tarball with a build provenance attestation, and the container checks the bundle with `cosign` before anything runs. This replaces the download rule of 2026-12-04 (#96, when the repository was private): install from a release tarball copied to the host. The `--tarball` route stays for an offline install; releases up to v0.2.2 carry no bundle and need `--skip-provenance`.

Decided (owner, 2026-12-26, #798): install on the host, update in the container. The pasted host line only installs and never changes a container that exists. The command `update` in the container installs a new release, and the host makes no snapshot. This replaces the update part of the decision of 2026-12-21 (#507).

Decided (owner, 2026-12-29, #924): an admin, and only an admin, can also start the update from the app (Settings, Version). The command `update` of the decision of 2026-12-26 (#798) stays, with the same behavior. The web host gets no root rights: it leaves only the empty file `update` in `/var/lib/tatl/requests`, and the root service `tatl-requests` then runs `update` without an argument. No release, address or command goes from the web to root, so a broken-into web host can only start the update to the newest signed release. `update` writes how far it is to `/var/lib/tatl/update-state.json`, which the web host reads. See [`deploy/proxmox/README.md`](deploy/proxmox/README.md), "Update and rollback".

Decided (owner, 2026-12-26, #808): the host script asks only what the host needs, and the rest of a new install is set up in the browser (see "Setup in the browser"). An install with all the values stays possible without a browser.

## Look and voice

**Decided (owner, 2026-12-04).**

- Direction: a night sky with gold fairy light in dark mode. Paper with indigo ink in light mode.
- Voice: first person, one line. Use it only for state lines and empty states. Errors stay plain.
- IP rule: Tatl and Zelda are Nintendo trademarks. All art is original: a gold light with four wings and a night sky. Do not copy or trace Nintendo sprites, the Triforce, Hylian script, logos or character designs. Do not add game quotes to the copy.
- IP exception: the owner made an explicit exception (2026-12-04) to the no-game-quote rule, for the one fairy line "Hey, listen!" of `AwaitingType`. No other game quotes.
- Reference (decided, owner, #617): the One light design in [`docs/design/one-light/`](docs/design/one-light/). It is a clickable prototype: run `python3 -m http.server` in that folder and open it over http (a file address does not load its modules). [`AUDIT.md`](docs/design/one-light/AUDIT.md) holds the screen specs and [`KIT.md`](docs/design/one-light/KIT.md) the components. Where the audit and `css/tokens.css` differ on a value, `css/tokens.css` wins. The folder is not served and not tested. "Built from One light" below says what the product has from it.
- [`docs/design/redesign/`](docs/design/redesign/) (owner, 2026-12-17) is history. It is no longer the reference.
- [`docs/design/mockup.html`](docs/design/mockup.html) is the older look. Only `tokens.css`, `components.css` and `build.py` still use it.

Rules of One light (decided, owner, #617):

- **One filled button:** a view has one filled button, the next step. Everything else is tonal or text. A selected thing has a tint and a check or a line, never the fill of a button.
- **One light:** a page has one fairy, and she sits at the next thing to do. The brand is a wordmark. Gold is hers and "needs you", never a button.
- **Nothing loops at rest:** no animation repeats while nothing happens. No animation moves a control, covers text or changes the opacity of text.

The mood is the state. It means the same everywhere and always comes with a word and a shape, never color alone. The colors of the product are tokens in `web/app.css`.

| Mood | When | Shape | Word | Color |
|---|---|---|---|---|
| `rest` | Nothing to do | none | none | gold |
| `listen` | Audio comes in or plays | sound bars | Listening | blue |
| `think` | Correcting, writing | pen | Correcting, Writing | violet |
| `ask` | Needs the owner | question mark, two heads, page, pencil (by need) | Needs you | amber |
| `done` | A moment after the work ends, then `rest` | check | Done | green |
| `trouble` | Failed | exclamation mark | Failed | red |
| `sleep` | Paused, or no Claude token | crescent, key | Paused, Needs a token | grey blue |

### Built from One light

The pages have the colors, the controls, the header, the ground and the fairy of the reference. The home list (#627), the recording page (#637), adding files, Settings, Users, sign-in and the profile menu (#651) follow the screen layouts of [`AUDIT.md`](docs/design/one-light/AUDIT.md). Where that file and this one differ, this file says what is built.

**Tokens.** The token part of `web/app.css` holds the colors, type, space, radius and time for paper and night (#618). The product follows the system theme; the sign-in and no access views are always night. `web/lib/tokens.test.js` computes the contrast of the text tokens and the field edge in both themes.

**Moods in styles.** Each mood has an ink, a tint and a light token. `data-mood="<mood>"` on an element sets `--m-ink`, `--m-tint` and `--m-light` for it. `--m-light` is for lines and decoration, never for text. The home page sets it on the strip, the rows, the empty list and a list that did not load (#627). A connection in Settings shows its state with a shape, words and a tone color (#656).

**Controls.** `web/css/parts.css` holds the shared controls (#619): button, icon button, chip, tabs, field, select, switch, checkbox, card, notice, action bar, list row, menu, dialog, toast and skeleton. The pages link it before `app.css`, so that a rule of one place wins. The primary button is indigo on paper and moonlight at night. A selected chip or tab has a tint with a line or a check, never that fill (`web/e2e/parts.e2e.mjs`).

**Header.** All pages have one header (#620): the wordmark "Tatl" at the left edge, the profile button at the right edge, an amber badge with a number for access requests, and the upload label while a file uploads. Under 700 px every page but home has one row of 56 px: back, the page title once the heading is scrolled out of sight (`web/lib/top-title.js`), and profile. The wordmark is not shown there.

**Ground.** `web/lib/backdrop.js` draws one fixed canvas behind each page (#621): a night sky with a few stars, or warm paper with a fine grain. It draws once, again when the page has loaded its content or shows another section (`groundLoaded`), when content changes size (another tab, new rows), and after a resize or a change of theme. No star comes within 24 px of text, a control or a column that scrolls (#695); a page that scrolls has none above or below its content. The ground reaches the right edge: there is no `scrollbar-gutter`, `html` and the fixed header are the viewport less `--sbw`, the width of a scroll bar.

**Titles.** Every `h1`, `h2` and `h3` uses `--h1`, `--h2` or `--h3` (#695): h1 and h2 are serif, 27/33 and 21/27 under 700 px. A heading that is a label (day of the list, side column, field) uses a sans token. A long title of the recording page on a phone uses `--h2`. The sign-in and no access views have their own sizes (#659).

**The fairy.** A page has one fairy of One light (#624). `web/lib/light-moods.js` holds her colors, poses and gestures for the seven moods, `web/lib/light-body.js` draws her (#622) and `web/lib/light-flight.js` moves her (#623). `web/lib/light.js` seats her on the page, and `web/lib/light-boot.js` loads it after the first paint. A page calls four functions:

| Call | Effect |
|---|---|
| `seat(el, mood, { size = 40, act })` | Sends her to `el` in that mood. `null` sends her home. The last call in a turn wins. |
| `act(name)` | One gesture: `nod`, `greet`, `shake`, `celebrate`, `startle`, or the gesture that starts a mood. In the air she does it after she lands. |
| `hear(level)` | The level, 0 to 1, of a voice that plays. She moves to it in mood `listen`. |
| `moment(el, mood, ms)` | A seat that `seat` cannot take from her for `ms`. The last `seat` call of that time applies after it. |

These pages call them; else she sits at home, in mood `rest`:

| Page | Her seat | Mood |
|---|---|---|
| Home | Start (the strip), above the words of an empty list, or by a list that did not load | `ask`, `rest`, `trouble` |
| Home, while recordings are worked on (#909) | the free place beside the title of a working row, one row after the other | `listen` while it listens or writes down, `think` after; `done` for a moment when it finishes |
| Adding files | Start, until the owner presses it | `ask` |
| Adding files, a new file | its row, for a moment | `listen` |
| Files dragged over the window | the half of the frame where the pointer is | `listen` |
| Settings, Connections (`web/lib/settings-seat.js`) | the connection that is tested, then for a moment the one that passed, else a missing or a rejected one | `listen` (Speech) or `think` (Claude), `done`, `ask`, `trouble` |
| Settings, "Try it" | the trial while it is written | `think` |
| Settings under 700 px | the row Users while somebody asks for access | `ask` |
| Users | the first open request | `ask` |

After a save of the voices, the answers or a correction, and after Start on the add page, the button reads "Saved" for a moment and she celebrates (`saved` in `web/lib/light-boot.js`). The sign-in and no access views have their own fairy (see "Login").

The seats of the recording view:

| Recording view shows | Her seat | Mood |
|---|---|---|
| The stage | the present step | `listen` for steps 1 and 2, `think` after; `rest` after 20 s without news |
| The picture of the coming text | the line that she writes, or the answer that she carries | `think` |
| The moment a recording gets ready | beside the title | `done` |
| A notice of `Failed` or a blocked state | at the left of the notice | `trouble` or `sleep` |
| The type choice | at the question, then at Start | `ask` |
| Details that wait | the first empty field (title, then people), then Save | `ask` |
| Voices | the open voice; the bar when all have a name | `ask`; `listen` while its sample plays, `think` while Claude is asked again |
| Questions | the open question, else the button that writes; a nod after an answer | `ask` |
| Possible errors (not while work runs) | the number of the open row | `ask` |
| The open text | left of Save, or at the notice of a newer text (#640) | `rest`; `ask` at the notice |
| A finished text | home | `rest` |

The rule for a seat: a seat is an empty element with `data-perch` that the page keeps free. She never sits over text or a control. Home is the element with `data-home` in the wordmark. A phone shows no wordmark on the pages but home: there her home is at the end of the page title (`titlePerch` in `web/lib/light.js`).

- She follows her seat on scroll and on a layout change.
- She is hidden while her seat is scrolled out of sight or under the header, and dims behind an open menu or dialog.
- A removed seat sends her home in mood `rest`. A seat that is not displayed sends her home in the same mood.
- `done` goes back to `rest` after 4.5 s. An unknown mood is `rest`.
- At rest she does a short gesture now and then. The frame loop stops while she does not move and while the tab is hidden.
- Reduced motion: no flight and no gesture. She stands at the new seat in the pose and color of the mood.

**Work in the list** (#909, `web/lib/light-rounds.js`). The order on the home page is: a seat of an open recording or of another part of the page, then Start, then the work, then home. `light.js` takes the work from `work(el, mood, { key })`: it applies only while no `seat()` wants her.

- A working row (`statusGroup` `working`) keeps a free place of 52 px beside its title. The row keeps its height, with her or without her.
- She stays 6 to 12 s at a row, then goes to the next working row in sight, from top to bottom and again. With none in sight she is at home.
- In mood `think` she writes: strokes of 24 px with a thin line of light that fades in 1 s. In mood `listen` she moves as to a voice. A burst takes 2 s and a rest 3.5 s.
- While Start wants her, she goes to a working row for 5 s about each 25 s. While rows are selected she is at home.
- A row that fails or waits is left at once. A row that finishes gets a short `done` of 0.8 s.
- 20 s without news of the server she goes home. News is an answer of the list or a live message. While work shows, the page asks for the list each 10 s, and draws nothing when the states are the same.
- Reduced motion: she stands at the first working row in sight, without strokes.

The ink that she writes with in the prototype is not drawn: the line of light of her work in the list is the only trace.

**Dates, messages and errors** (#660). `formatWhen` and `formatSpan` (`web/lib/status.js`) write each date: "Today", "Yesterday", else the day and month in the order of the browser language, with the year only when it is not this year. The home page shows one message at a time for 4 s, or 8 s when it has Undo or a link; it stays while the pointer or the focus is on it. `recording.html` shows the shape of the page when the load takes more than 200 ms. A recording that did not load is one sentence with one button.

## Not in scope now

- Live recording in the PWA (you record with the phone's recorder app).
- Speaker identification by voice.
- Team tenants and sharing.
- AI actions on the vault. A later version (see "AI actions").

## Open questions

3. Vault access: which option, and in which version?
4. Retention: when does Tatl delete the audio and the WAV? After Done, after N days, or never?

Closed: the LLM provider is Claude Code (see "LLM provider"). The stack is .NET (see "Hosting and stack"). Speech auth starts with option B. Upload uses tus. The deployment target is a Proxmox Alpine LXC, as Squirrel (owner, 2026-12-04).
