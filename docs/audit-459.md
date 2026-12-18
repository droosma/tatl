# Audit of the new workspace (#459)

Compared `v0.1.25` with `main`. Each row was found in the code, and the whole walk is in `web/e2e/walk.e2e.mjs`.

## Functions of v0.1.25 and where they are now

| v0.1.25 | Now |
|---|---|
| Home: list of recordings, date groups, one row = one link | Same list. A row opens in the work area (1440 px) or the read view. |
| Search, status filter, tag and people facets, period, sort | Search `#q`, pills `#pills`, `#filters` (tags, people, period) and `#sort`. All in `list-filter.js`. |
| `Select` button, bulk bar, bulk dialog (add people, Ask, Download, delete) | A circle on each row starts the selection. The bar has People, Tag, Processed, Download and Delete. Delete and the changes wait 6 s with Undo. Ask for names is in the People part. |
| Pane buttons Open, Copy, Download | Open stays `#paneOpen`. Copy and `Processed, next one` sit under the status card of the read view. Downloads are in "Take it with you". |
| Row delete (swipe, hover, confirm row) | Same. |
| Escape closes the pane or the selection | Same. |
| Ctrl+Enter next question or voice, arrow keys in the carousel | Ctrl+Enter stays. All voices are on one page now, so no arrow keys are needed. |
| Add page (one file) | One sheet for many files (`add.html`, or the work area), with Start all and Join. |
| Recording page: status, questions carousel, who is who, corrections, details, downloads | Read view with the tabs What was said, Word for word and Details. Who is who and Questions are cards. Downloads are in "Take it with you". |
| `types.html` (output types) | `types.html` goes to the output types on Settings. |
| Settings: Speech, Claude, steps, people, tags | Same cards, now with the fairy picture and one Cancel. |
| Profile menu, sign out, update check, offline outbox, share target | Unchanged. |

No function is missing.

## Findings fixed

- Settings: the Speech and Claude cards have the 56 px fairy. The open form had two Cancel buttons. Only the head button stays.
- Add sheet in the work area: Join and Start all stay at the bottom of the work area while the files scroll.
- Read view: the "Make the web page" button lines up with the links (checked, no change needed).
- Dead code: unused CSS rules (`.carousel-head`, `.who-row`, `.q-text`, `.edit-btn`, `.edit-cell`, the "caught" celebration) and two double rules.
- The home page with 200 recordings drew all rows in 166 ms (headless Chromium, local fake data).
