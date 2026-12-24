# Tatl: UX audit and screen specs

Basis: every picture in `now/`, the code in `rel2/web`, and 20 extra captures in `audit/shots/` (full pages, 820 and 1100 px, filters, selection, edit). Numbers marked "measured" come from the running pages. "Now" is at 1440x900 or 390x844.

## Verdict

The parts work, but the pages do not lead. Three causes explain most of it:

1. **Chrome comes before content.** On a finished recording the text starts at y 455 on a phone and about y 500 to 530 on a desktop (measured). Title, date, a card that says "Done", five finished steps and a button row stand before the reason you came.
2. **One fill means five things.** The same indigo (gold at night) marks the primary button, the selected pill, the pressed chip, every play button and the chosen model. The who-is-who screen shows seven of them at once. At night gold is also "needs you" and the fairy, so her light has no meaning left.
3. **The fairy decorates, she does not point.** She appears as a logo, on the Start card, in the status card and twice on Settings. She darts at random, tugs a button every 6 s and beats her wings on a page that is finished. On a phone she covers the word "Listen".

The redesign: one frame, one primary per view, one fairy who sits at the next thing to do.

## What else is wrong (beyond the known list)

| # | Finding | Evidence |
|---|---|---|
| 1 | The header jumps between pages. Brand x: 28 home, 416 recording, 176 settings, 352 users. The profile button moves just as far. | measured |
| 2 | "You can leave. I call you when I need you." is not true. There is no notification code. | no hit for Notification or push in web/ or src/ |
| 3 | At night the primary button, the selection and "needs you" are all `#FFD66B`. | app.css dark tokens |
| 4 | The step you are at is the hardest to read: `blink` takes bar and label to 35% opacity, about 2.2:1 on white. It also blinks while Tatl waits for you. | app.css `.is-busy .steps li.now` |
| 5 | Step names contradict her line. While transcribing, "Listen" is finished and "Write it down" is active, and she says "I am listening to every word". | status.js |
| 6 | "4 recordings need you" counts the one that is paused on the usage limit. You can do nothing there, and Start walks you to it. | list-filter.js `NEEDS` |
| 7 | A rejected Speech key makes Retry the big button. Retry fails again. Open Settings is the real next step and is a small link. | failed-* |
| 8 | Failed and Paused look the same: same grey fairy, same full-width Retry. The good line "Out of breath. I try again in about an hour." is written but never shown. | recording/status.js `droop` |
| 9 | After a language change, a finished recording shows a "Transcribe again" button without a reason. | status.js `transcriptOutdated` |
| 10 | On a phone the names in who-is-who start at y 879, below the fold. Save is at y 1242. On a desktop Save is at y 984. | measured |
| 11 | On a phone "Write the final version" is the only filled button before you have answered anything. It invites you to skip. | questions-phone |
| 12 | The phone bar (Copy, Edit, Processed) stays on every tab. On Word for word it covers Use it, Keep and Type. | words-phone |
| 13 | On a phone Processed goes back to the list without Undo. The desktop has Undo. | recording-boot.js `onProcessed` |
| 14 | "Processed" is a state used as a button. On a processed recording the button still offers it. | read.js |
| 15 | The row has two circles that look like checkboxes. The left one (a status icon) selects; the right one (looks like a radio) processes. | home-* |
| 16 | The loudest thing in the list is a solid red trash button under the pointer. It covers the tag. | read-desk |
| 17 | Dates mix two orders in one list: "Wed, Dec 23" next to "21 to 22 Dec". `range()` builds its own order. | date-groups.js |
| 18 | "Expires about Sun, Aug 1." has no year. The token expires in 2027. | settings; formatWhen |
| 19 | Native blue checkboxes on Settings and in the filters. No `accent-color`. | settings-*, filters |
| 20 | The large fairy has a cut-off left wing: the art is wider than its viewBox. | empty-*, signin-* |
| 21 | Many words for one thing: output, write-up, text, files, final version, final tattle, what was said. Also attendees / people / who was there. | copy |
| 22 | Four ways to confirm: a row that turns into a question, a panel part, a card in Details, and the browser's own box. | code |
| 23 | Files can be dropped anywhere, but nothing shows while you drag. | add-sheet.js `listenForDrops` |
| 24 | Settings is 3128 px high on a desktop, 4058 px on a phone, with an empty hole of about 470 px at the right of Tags. | measured |
| 25 | Leaving Settings drops typed type text without a word. | settings-types.js: no dirty check |
| 26 | "I could not fetch your recordings. Reload the page." while the page already retries every 2 s. | index-page.js `reload` |
| 27 | Stars shine through the letters on sign-in and no-access. | signin-*, noaccess-* |
| 28 | Each status icon has its own sparkle, and the date rail adds dots that look like more statuses. The "today" dot looks like "needs you". | home-* |

## Rules

1. One filled button per view. It is the next step. Everything else is tonal (`--surface-2`, no border) or text.
2. Selected is never filled like primary. Selected = tint + a check or a 3 px line + `aria-pressed`.
3. One fairy per page. The brand is a wordmark. No other image of her.
4. The mood color means one thing everywhere, always with a word and a shape. At night the primary button is moonlight (`#ECE9FF`), so gold belongs to her.
5. Content first: first line of a finished text at y <= 240 desktop, <= 210 phone (one-line title). First row of the list at y <= 215 phone.
6. The main action is always in view: in the title row when you read, in the action bar when you fill in.
7. The phone bar holds the actions of the tab you see, at most one filled.
8. At most one frame around anything: pane, then content. No card in a card.
9. All blocks of a page share one left and one right edge. The header never moves.
10. A state is said once: one title, one line of hers. Progress shows only while work runs.
11. Nothing loops at rest. No animation moves a control, covers text or changes text opacity.
12. Every destructive act asks in place with Keep and Delete, focus on Keep. Every reversible act has Undo for 8 s, on every device.

## Layout frame

**Desktop, from 1024.** Header 64 px, full width, inner max 1440, padding 24. Brand at the left edge, profile at the right edge, on every page. Page grid under it: list 384, gap 24, pane the rest (984 at 1440). Pane radius 20, padding 32 top, 40 sides, so 904 inside: text 640, gap 40, side 224. The side drops under the text when the inside is under 820. The pane goes to 16 px above the window edge and scrolls on its own.

- Header content on home: brand in the list column, search from the pane's left edge (x 432), 420 wide, then upload status, Add recordings (tonal: the pane holds the one filled button; filled only when the list is empty), profile.
- Own page, Settings, Users: one 904 column, centered (x 268 to 1172 at 1440). Title, tabs, text and side all use its edges.
- Reading: actions in the title row, right aligned. Filling in: action bar 72 px, sticky at the pane bottom, hairline on top, primary right, status text left.

**Tablet, 700 to 1023.** One column, max 720, padding 24. As the phone, with the actions in the title row.

**Phone, under 700.** Padding 16. Header 56: on home brand, search icon, profile; on other pages back (44), one line of title that shows once the h1 scrolls away, profile. That merges the present brand row and back row (104 px). Bottom zone: action bar 64 + safe area, buttons 48 high. Home has a 56 px Add button there, right 16, bottom 16. Scroll area gets 96 px at the bottom.

**Sizes.** Title 28/34 desktop, 24/30 phone, two lines at most. h2 20/26. Text 17/27. Controls 16. Meta 14. Radius: controls 12, panes 20, chips round. Space 4, 8, 12, 16, 24, 32, 48. Targets 44.

**Perches.** Every view names its perches (`data-perch`). A perch reserves an empty slot beside the target; she never sits over text. Sizes: 28 px at the wordmark (home), 40 at a row, card or button, 88 on the stage. Order of choice: the open recording's next step, else trouble or ask in the list, else work in progress, else home at the wordmark.

**Mood tokens** (ink on tint; all at least 5.4:1 on tint, page and surface):

| Mood | Light ink / tint | Dark ink / tint | Shape | Word |
|---|---|---|---|---|
| rest | #6B4A00 / #FFF4D6 | #FFE3A0 / #37301C | none | none |
| listen | #0B5A8A / #DDF0FB | #8FD3FF / #15324A | sound bars | Listening |
| think | #5B3A9E / #ECE5FA | #CDB8FF / #32265C | pen line | Correcting, Writing |
| ask | #7A4300 / #FFE7B8 | #FFC65C / #43310F | question mark | the question |
| done | #17603D / #DDF3E7 | #7EE0B1 / #173A2E | check | Done |
| trouble | #A8321A / #FBE3DC | #FF9C7F / #4A2118 | exclamation mark | Failed |
| sleep | #4C5468 / #E8EBF2 | #C9D2E6 / #2A2F45 | crescent | Paused |

## Screens

### 1. Home, desktop

**Goes:** the empty row with More filters, the date rail and its dots, the fairy image on the Start card and the logo, sparkles in the icons, tag outlines, the solid red trash button.

**List column, in order:**
1. Needs strip, 56 high, ask tint, radius 14: "3 need you" (16/600) and **Start** (tonal, 44). No second line. Hidden at zero; then her calm line stands here, 40 high.
2. Filter row, 44: text tabs Open, Needs you, Processed, All (14/600, selected = 3 px line), and a 44 px filter icon at the right with the count badge. Label "More filters".
3. Date heads, 32, sticky: "Today" 14/600 and the date in muted text. Count at the right.
4. Rows, 60. Marker 32 in a 44 target, gap 12, title 16/600, second line 14: time, then the state or the people. Tags as plain muted text at the right of line two, dropped first when it is narrow.

**Row controls:** pointer or focus on a row turns the marker into an empty checkbox (select). At the right: a check icon with the tooltip "Mark processed", and a grey trash icon that turns red only under the pointer. The trash gets its own 44 px, so it covers nothing. Selected row: tint + 3 px line.

**Icons per need:** answers = question mark, names = two heads, type = document, details = pencil. Paused = crescent.

**Pane:** opens the first thing by itself: the newest that needs you, else the newest finished one, else the calm state. It takes no focus and `?open=` wins. After Escape it stays empty until you choose. Start must then focus the question of the recording that is open and untouched; today `startTarget` would skip it.

**Count:** without BlockedQuota.

**Fairy:** at the next step in the pane. With an empty pane: at the left of Start (ask), or at home on the wordmark (rest). While you hover a row she turns toward it, no more.

### 2. Home, phone

**Order and height:** header 56, gap 8, strip 56, gap 8, tabs 44, gap 8, date head 32, first row at y 212 (now 394). Search opens in the header row from its icon and stays open while it has text. **Add** is a 56 px filled button bottom right: plus icon + "Add". It is the file picker, as now. It hides while you select.
Swipe left still shows Delete. Long press on a row also starts selecting; press on the marker keeps working.
**Fairy:** at the left end of the needs strip, 40 px slot. With no needs: on the Add button's left, resting.

### 3. Home, empty

**Now:** search, filters and four pills for an empty list, two empty columns, a clipped fairy, and the only action far away in the corner.
**New:** no search, tabs, filters or split. One centered block, 440 wide, top at 28% of the height: stage 88 px fairy, *Nothing to tattle yet.* (22/30 serif), "Bring me a recording. I listen, then I tell you who said what.", filled **Add recordings** (52 high, 240 wide), and under it 14 muted: "or drop audio files anywhere. m4a, mp3, wav, aac". The header hides its own Add button here. On a phone the button sits in the bottom bar, full width.
**Fairy:** drifts above the button. When you drag files over the window she flies to the pointer's half and the whole page shows a dashed 2 px frame with "Let go. I catch it."

### 4. Profile menu

**Goes:** big avatar block, filled Add, red badge.
**New:** 320 wide, radius 16. Name and role on one 48 px line. Then "Asks for access": 56 px row with avatar 36, name, **Add** (tonal), and "Not now" as an icon button with label "Do not add Joost". Then Users, Settings, Sign out, 44 each. Badge: ask tint with a number, not red. Red is for failed.
On a phone: full width minus 32, opens under the header.
**Fairy:** none. She stays where she is and dims behind an open menu.

### 5. Filters

**Now:** a full-height drawer with a 50% black sheet over the list you are filtering.
**New:** same content and same button. From 1024: a 320 panel that covers the list column only, no backdrop, so the pane stays readable. Head 56: "Filters", "Clear all" (when any), close icon. Order: Period, People, Tags, Status, Sort. People and tags as 36 px chips in 44 rows, checked = tint + check. Foot, sticky: **Show 6 recordings**, live count. On a phone: a bottom sheet, 85% high, same foot.
**Fairy:** stays.

### 6. Several selected

**Now:** the open panel takes 378 of 840 px of the list and covers what you selected. Six pills in two rows.
**New, desktop:** bar in the list column bottom, 56: "2 selected", icons with labels under them (People, Tag, Processed, Join, Download), Delete at the end, close. "Select all 10" sits in the date head row of the list. People, Tag and Delete open their part in the pane area as a 420 wide panel beside the list, so the list stays visible.
**New, phone:** the bar replaces the bottom zone, 72 high, five 44 px icon buttons with 11 px labels; Delete and "Select all" under "More". A part opens as a sheet of at most 60%.
Download: say how many have a write-up before the press.
**Fairy:** goes home. Selecting is your work, not hers.

### 7. Finished recording (read, done)

**Goes:** the status card and its five steps, the "Open on its own page" row, the separate button row, the grid lines of tables.
**Order, desktop:**
1. Title row: h1, then right: **Copy** (tonal), **Edit** (tonal), **Processed, next one** (filled), and a 44 px icon "Open on its own page".
2. Meta, 14: date, people.
3. Tabs 48: What was said, Word for word, Details. Word for word gets a count when something is open: "Word for word 3".
4. Notices, one line each, tint, only when true, always reason + button: "The text is older than your last change. **Write it again**." / "The language changed. Transcribe again." / "Type deleted. The text stays as it is." / "Edited by you. Back to Tatl's version."
5. Text at y 238. h2 with 24 above, 8 below; the first h2 has no space above. Tables: hairlines between rows only, no outer box, header 14 muted, columns top aligned.
6. Side 224: Who spoke, Tags, Take it with you. Downloads are rows of 44: Web page, Markdown, Transcript with names, Transcript, corrected, Transcript, as I heard it. The web page row reads "Web page" + "Make", then "Making it", then it is a download like the rest.

**Phone:** h1, meta, tabs, text at y 174. Bar: Copy (icon + label), Edit (icon + label), **Processed** (filled, flexible). Processed returns to the list with a toast: "Weekly sync is processed. Undo".
**Already processed:** the button is tonal and reads "Back to open". It sends the same call as the row tick.
**Fairy:** when it finishes while you watch: she runs the five steps, they turn mint, the stage folds within 700 ms, she lands beside the title in mint and says *All told.* for 4 s, then flies home and turns gold. On a later visit she is home from the start, still. If you scroll or type, she skips the show.

### 8. Edit the text

**Now:** the card stays above, Save is only at the very top and the very bottom of a long text, everything is in a box in a ring.
**New:** the title row changes to **Save** (filled) and **Cancel**, sticky under the header. The field has the same width, size and position as the text, no fill, only a hairline frame, so nothing jumps. Tabs and side dim but stay. Phone: Save and Cancel in the bar, above the keyboard.
**Fairy:** at the left of Save, faces the caret, quiet.

### 9. Tatl works (progress, write)

**Now:** 434 px card with a 190 px empty stage, then two unselected tabs over an empty page.
**New:** a stage without a frame, 232 high desktop, 216 phone, tint of the mood fading to the page. From the top: fairy 88 on the progress line; the line, 640 wide, 5 segments of 6 px with labels under them (14, active 600 and ink color, others muted); her line 22/30 serif; "You can leave. I keep working." 14.
She stands **on** the active segment and hops to the next when the step changes. The bar and the fairy are one thing. The label never blinks; the active segment fills with a slow light only while events come in.
**Step names:** Listen, Write it down, Correct, Who is who, Write it up, as the prototype and `KIT.md` show them. Uploading, queued, converting and transcribing are step 1, Listen.
**Phone:** five segments, but only the active label: "2 of 5 · Listen".
**Under it:** tabs with Details open while there is no transcript ("While I listen, tell me who was there." above People), Word for word open once there is one.
**Upload:** the same stage, segment 1 fills with the percentage, "Carrying it over." and "Uploading 42%". On-device files: "Keep this page open until the upload is done." only where the browser needs it.
**Fairy:** listen: still, sky blue, wings folded, leans to the sound and swells a little. Think: violet, short strokes left to right along the segment, stops, looks, goes on. Both rest after 20 s without news.

### 10. Who is who

**Goes:** the step card, the outer card, three equal columns, four headings that say the same.
**Heading:** "Who do you hear?" with "1 of 3" at the right. One line of hers: *Pick a name and I play you the next voice.*
**Desktop:** one row per voice, hairlines between, no boxes. Row at rest 72: play 44 (tonal), wave 160x32, quote in one line, the name or "Not named". The active row opens to about 176: play 56 (filled is not allowed here; ask tint), wave, the whole quote, name chips 44 on one line, and under them 14: the reason ("I think Mara: opens the meeting."), **Other parts**, **Ask again**. Three voices + heading fit in 380 px, so Save is in view.
**Suggested is not chosen:** a name she suggests has a dashed outline and "I think". It turns solid with a check when you press it, or press Enter. The label Guest-1 is 13 muted.
**Action bar:** left "The right name is not here? Change the people", right "Go on without names" (text) and **Save names** (filled; "Save 2 names"). Keyboard hint in the bar, desktop only.
**Phone:** one voice per screen. Header 56 (title in it, "Later" at the right), heading 32, dots 24, play 72 and wave on one line, quote of up to 3 lines, then the names as a 2 column grid of 56 px buttons that ends 16 px above the bar. Everything within 844. "Other parts" and "Ask again" as text above the names. Bar: Back, and **Next voice** that becomes **Save names** on the last one.
**Fairy:** ask, on the active voice's play button. When it plays she turns sky blue and pulses with the real peaks of the clip. When you pick a name she flies to the next row and your eye with her.

### 11. Questions

**Goes:** step card, outer card, yellow slab, the inner white box with its own scroll, line numbers.
**Order:** h2 "3 questions for you" with "1 of 3"; then a list with hairlines. The open question: text 20/28; 14 muted, one sentence: "Bram said maybe, nobody confirmed it. This changes who does it."; the quote: 3 px ask line at the left, play 44, three lines, the cited one in full ink, "Show more around it"; answers as 48 px tonal buttons in one row (phone: one per line, full width); "I don't know" as text; the own-words field with **Answer** inside its right end, shown once you type.
**Answered:** one line of 52 with a check, the question and the answer at the right. Press to change.
**Kind texts:** decision "This changes a decision." action "This changes a to-do." owner "This changes who does it." deadline "This changes a date." term "I want to spell it right." identity "I want to know who this is."
**Action bar:** none answered: "Write it without answers" (tonal). Some: **Write the final version** (filled), left "1 question stays open." All: the same, left empty, title "That is all I wanted to know".
**Phone:** the answers sit under the thumb: the bar stays tonal until you answered one, so it does not compete.
**Fairy:** ask, at the left of the open question's first line in a 40 px slot (phone: on the 3 px line of the quote's top end). An answer gives a short nod, then she goes to the next question. After the last one she flies to the button.

### 12. Choose a type

**Now:** *Hey, listen!* in 26 px, but no text says what to do. The chips, then a Start button that looks broken.
**New:** h2 "What should I write?", her line *Hey, listen!* above it (18 serif). Types as rows of 64, max 480 wide, one per line: name 16/600 and the first line of its instructions in 14 muted (when there is one). Press selects (tint + check). Bar: **Start**, disabled until a choice, then "Start with Meeting". One type: selected already. Text link: "Change the types" to Settings.
Tabs below stay.
**Fairy:** ask, lively, beside the h2; after a choice she sits on Start.

### 13. Failed

**New:** no large stage. A notice block at the top of the pane, trouble tint, radius 14, padding 20: h2 with the real problem "The Speech key was rejected", one sentence "Check the key and the endpoint, then try again.", buttons. When the reason has a Settings action: **Open Settings** filled and "Try again" tonal. Else **Try again** filled. Truncated: "Speech covers 62% of the recording." with **Accept it as it is** and "Transcribe again (this calls Azure again)" with the question in place.
Say what is safe, in 14: "Your recording is safe." when the original exists.
The finished steps show as text: "I got as far as Listen."
The list row says the problem too: "Speech key rejected" in place of "That did not go well".
**Fairy:** trouble, low at the left end of the block, wings down, ember light that sinks and comes back once. She lifts her head when you point at the button. No pulse on the button.

### 14. Paused (usage limit) and no token

**Paused:** sleep tint. h2 "Paused", her line *Out of breath. I try again in about an hour.*, 14: "The Claude usage limit is reached. You do not have to do anything." Button "Try now", tonal. No filled button on this screen.
**No token:** sleep tint. h2 "I need a Claude token", her line *I lost my voice. Give me a Claude token.*, **Open Settings** filled, "Try again" tonal. Counts as needs you.
**Fairy:** sleep: moon silver, wings folded, sits on the edge of the block, one slow breath about every 5 to 8 s, then still. On retry she stretches first.

### 15. Word for word

**Goes:** filled filter pills, three outlined circles per row, "=" as an icon for Keep, the 44 px dashed box in the middle of a sentence.
**New:** a segmented control 44: Not sure 3, Corrected 4, Whole transcript. One line of hers. List with hairlines. Row: number 13 muted, play 44, speaker 14/600, sentence 17/28 with the heard word wavy and the suggestion as a 28 px mint chip in line (hit area 44).
**The active row** shows its buttons under the sentence as words: **Use "revue"** (mint tint), **Keep "review"**, **Type it**. Other open rows show "Check". One active row at a time, on every width. Up, Down moves; 1, 2, 3 answers.
After an answer the row closes to one line with "Changed. Undo".
Whole transcript: find field and "Next match" on one row, sticky under the tabs.
**Phone:** the three buttons of the active row go in the bottom bar (3 equal, 48). Copy, Edit and Processed are not on this tab.
**Update bar:** "2 changes. I update the text when you are done." + "Update the text now", in the action bar, no image.
**Fairy:** sits at the number of the active row and moves with it. Think while the text is updated.

### 16. Details

**Goes:** the card, the second title "Details", the second card for Delete, seconds in the time.
**Order:** Title; Type; People; Tags; then Recorded and Language side by side (phone: under each other). Fields: max 640, 44 high, radius 12, `--surface` with a border. People and tags: chips and the field in one box, placeholder "Add a name", "Add a tag". Help text for language under the field, not behind "i".
**Save** in the action bar; it shows when something changed, with "Not saved yet" at the left. Delete: text button at the end, "Delete recording", question in place.
Phone: Save is the only thing in the bar on this tab.
**Fairy:** ask at the first empty field when the recording waits for details; else home.

### 17. Add recordings

**Now:** the shared fields come before the files, on a phone the first file is at y 715 and Start at y 1177. The first field has no label and is 8 px out of line.
**Order:**
1. h1 "2 recordings" and at the right "Add more" (text, file picker).
2. Files, rows of 64: title (editable, 16/600), 14: file name, size; at the right the state as words and a ring of 24 px; "More" as a chevron, Remove as an icon with a label. Under the rows, with two or more: switch "Join into one recording".
3. "For both" (or "For all four"): Who was there? (chips of the six people used most + "Add a name"), Tags, Type. Three rows, no tint box. Line: "You can also do this later."
4. Action bar: left "They keep uploading while you do something else.", right **Start both**. Sticky on every width.
Joined: rows get a handle and up and down buttons, with the title and language of the joined recording above them.
One file: Title and Who was there first, one screen on a phone.
**Dropping:** see Home, empty. Refused files: one line, "Not added: notes.txt. Only m4a, mp3, wav and aac."
**Upload status** in the header is one 44 px pill "2 files, 40%". On this page it is hidden, as the rows say it.
**Fairy:** listen blue; she catches each file: flies to its row and the ring starts. Shared from the phone: *Caught it.* Then she sits at Start.

### 18. Settings

**New frame:** the 904 column: section list 200 (sticky), gap 40, content 664. Sections: Connections, How carefully I work, What I write, People, Tags, and Users for an admin. One section shows at a time, with its hash (`#types` keeps working). Phone: a list of six rows of 56 with the present value ("Connections: both work", "People: 24"), each opens its section with Back.
**Connections:** two rows with a hairline. "Azure Speech", *My ears.*, then 14: the host name, the last four characters. State as words with a shape: "Works. Tested Tue 22 Dec." / "Not tested" / "Key rejected". Buttons together at the right: Test (tonal), Replace (text). Replace opens in place. Claude: "Expires about 1 August 2027."
**How carefully I work:** three equal rows of 72: name and purpose left, segmented control right, switch at the end where the step can be off. Off dims the control. Switch in our own colors. "Other" opens its field below.
**People, Tags:** filter 44, chips with counts, the edit panel right under the chosen chip row, not at the end.
**Fairy:** one. She sits at the connection that needs something (missing: ask; rejected: trouble), flies to a connection while it is tested (listen for Speech, think for Claude), then done. When all is well she is home.

### 19. What I write (types)

`types.html` is only a redirect to `/settings.html#types`. Keep it.
**Now:** each type is an open form of 587 px, "Try it" is mixed with Save, Delete stands as loud as Copy, and typed text is lost when you leave.
**New:** list and editor. Rows of 56: name, first line of its instructions, chevron; "Add a type" as the last row. A row opens its editor in the section (Back on a phone):
1. Name. 2. "What should be in it?" textarea, 12 rows, UI font, with the note "I always add my own rules: language, accuracy and questions." 3. "What I say while I write", placeholder "Writing Meeting", optional.
4. Block "Try it": the recording select and **Try it** (tonal) on one row, the result under it with "The recording did not change."
Action bar: **Save** (filled, only when changed, "Not saved yet"), Copy (text), Delete (text, asks in place, says "Used by 2 recordings that wait" when it cannot).
Leaving with changes asks "Leave without saving?" with Stay and Leave.
**Fairy:** think, at the Try it result while it is written. Home otherwise.

### 20. Users

Same frame as Settings, section Users, URL stays.
**Order:** 1. "Asks for access" when somebody does: rows with **Add** and "Do not add". Today this is only in the profile menu, where nobody looks for it on this page. 2. Add a person: field with "GitHub user name" as label and placeholder, Add inside its end. 3. People, rows of 64: avatar 40, name, 14: login (only when it differs from the name) and role in words ("Admin, you"). At the right a menu "..." with Make admin, Remove. Remove acts at once with Undo ("Let in again"). 4. "Removed", its own group at the end, muted: Let in again (text), Clear data (text, asks in place).
Last admin: 14 text "The last admin stays."
**Fairy:** ask at an open request. Else home.

### 21. Sign in

Keep: night sky, the headline, her line, the example. It is the best screen.
**Fix:** no star within 24 px of text; the fairy not clipped; one left edge; the example ties to her. Desktop: two columns 520 and 440, gap 96, both centered on one line. Headline 64/68. Phone: button 56 in the bottom zone, example between the headline and the button, no fairy in the corner.
Button: moonlight, she is the gold.
**Fairy:** the show. She comes in from the edge, passes Mara's line and Bram's line (blue light, the words get their full ink as she passes), circles once, and "Decided" and "To do" light up (mint). Then she lands on the sign-in button and turns gold. 4 s, once. The text is readable from the start; the button works from the first frame.

### 22. No access

Keep the words. h1 "You are not on the list yet" 36. "Ask for access" filled, "Sign out" as text, 56 high. After the press the button turns into the line "I asked. You can come in as soon as you are added." and a "Try again" button in place of "Reload this page".
**Fairy:** ask at the button. After the press she carries the note off the top edge, and comes back in moon silver to wait. Reduced motion: only the color and the text change.

### 23. Loading, messages, errors

- Skeleton in the final shape: title, meta, tabs, four text lines. It appears after 200 ms. No status card in it.
- Toast: bottom left of the pane on a desktop, above the bar on a phone. One at a time. 4 s, with Undo 8 s.
- List did not load: "The recordings did not load. I try again." with **Try now**. The page does retry.
- Not saved, not found: plain, one sentence, one button.
- Dates: one formatter for all (`Intl.DateTimeFormat`, `formatRange`). A year shows when it is not this year.

## Words

| Now | New |
|---|---|
| Output type | Type |
| Write output again, Write output | Write it again, Write it |
| The output is outdated. | The text is older than your last change. |
| Attendees | People |
| Retry | Try again |
| Waiting for speaker names / your answers / a type | gone: the heading asks the question |
| You can leave. I call you when I need you. | You can leave. I keep working. |
| All told. Your files are below. | All told. |
| Accept anyway | Accept it as it is |
| Start all two | Start both |
| 2 recordings coming in | 2 recordings |
| Changes the owner | This changes who does it. |
| More around L0006 | Show more around it |
| Sections and focus | What should be in it? |

## Motion to remove

Random darts (1.6 to 4.2 s), the tug of the main button every 6 s, the gold pulse on every row that needs you, the pulse on Retry, the blinking step, the bob of the gate fairy, the endless wing beat at rest, the constant dust. Measured: 8 endless animations with one open recording in the pane, 2 on a finished recording.

## For the owner to decide

These touch a decision in DESIGN.md. "Decided" means that DESIGN.md records it. "Open" means that it does not, so ask the owner before you build it.

1. A paused recording (usage limit) no longer counts as "needs you". **Decided** (owner, #617).
2. The pane opens the next recording by itself. **Decided** (owner, #617).
3. The red trash button on each row turns grey until you point at it. **Open**: the prototype shows it grey.
4. Settings shows one section at a time, not all cards. **Decided** (owner, #617).
5. The step names change to "Listen, Write it down, Correct, Who is who, Write it up". **Open**: the prototype shows these names.
6. Voices as rows, not side by side. **Open**: the prototype shows rows.
7. At night the primary button is moonlight, not gold. **Open**: the prototype shows moonlight.
The tab names, the four filters and the drawer content stay as decided.
