# The kit: how to make a screen

Look at `#/kit` first: every component is there, live, in both themes. Then read `js/screens/read.js` and `js/reading.js`: they are the model.

## 1. A screen in five steps

1. Make `js/screens/<name>.js`. The line in `js/screens/index.js` exists already. Until the file is there, the demo shows "Not drawn yet."
2. Export this:

```js
import { h, button, heading, actionBar, perch, voice } from '../kit.js';
export default {
  route: 'type', title: 'Choose a type', area: 'At work',
  layout: 'split',            // 'split' (default) | 'page' | 'bare', see below
  // list: true               // phone and tablet show the list column, not the pane (home and what lies on it)
  // group: 'reading'         // screens of one group and one recording: the head stays, only [data-move] moves
  // back: 'settings'         // where Back goes; default 'home'. Also (ctx, params) => ['settings', { part: 'types' }]
  // add: true                // layout 'page': show Add recordings in the header
  render(root, ctx, { id }) {
    const rec = ctx.store.get(id), slot = perch(40);
    root.append(h('div.row', slot, h('h1', rec.title)), voice('Hey, listen!'));
    ctx.bar(actionBar({ status: 'Choose one first.', actions: [button({ label: 'Start', kind: 'primary' })] }));
    ctx.seat(slot, 'ask');
  },
};
```

3. Put what the kit does not have in `css/<area>.css` (list, reading, work, account; all four are linked). Prefix your classes (`.who-row`). Do not change kit.css or tokens.css for one screen. A real gap in the kit: tell the design lead.
4. Every control acts: on the store, moves on, or opens something. Else leave it out.

| layout | What you get | root is |
|---|---|---|
| split | header, list column (kept between screens), pane | the inside of the pane: 904 wide at 1440, 536 at 1024 |
| page | header with Back, one centered column of 904 | the column, on the ground |
| bare | nothing (sign in, no access) | the whole product, no padding |

`h1` is always there, once, in `root`. On a phone the header shows its text when it scrolls away, and the page title comes from it. If it would be ugly, give it `class="vh"`.

**Render again.** `ctx.refresh()` draws your screen again with the same scroll and no move. For one row, replace that row. After `store.update(...)` the list column updates by itself.

## 2. ctx

| | |
|---|---|
| `go(name, { id })`, `open(rec)`, `next(exceptId)` | a screen; the right screen for the state of a recording; the next one that needs you (else home) |
| `store` | see 7 |
| `seat(el, mood, { act, size })` | where she belongs now, see 5. `seat(null)`: home |
| `fairy.act(name)`, `.hear(0..1)`, `.lookAt(el or null)`, `.setMood(m)` | nod greet shake celebrate startle; the level of a voice; her attention |
| `bar(el)` | the action bar at the bottom of the pane; on a phone the thumb zone. `bar(null)` takes it away |
| `toast(text, { undo })` | 4 s, with Undo 8 s. One at a time |
| `menu(anchor, items, { align })` | `[{ label, icon, onClick, danger, checked }, null]`, null is a line |
| `sheet({ title, content, foot })` | bottom sheet on a phone, dialog on a desktop. Gives `close()` |
| `layer(el, { anchor, modal, place, onClose })` | the base of both. For a panel of your own: `place: 'my-class'` and position `.layer-box.my-class` |
| `later(fn, ms)`, `onLeave(fn)`, `onChange(fn)` | timers and listeners that die with the screen. Never a bare setTimeout or setInterval |
| `size()` | 'desk' from 1024, 'tablet' from 700, 'phone'. Only when the structure differs; it renders again when this changes |
| `narrow()`, `still()`, `announce(text)`, `scroller`, `list` | not desk; no motion wanted; for a screen reader; the scrolling element; the list column (`list.rowOf(id)`, `list.stripPerch()`) |

## 3. Components (js/kit.js)

```js
h('p.meta', { 'aria-label': 'x', onclick: fn, style: { width: '4px' } }, 'text', child, cond && other)  // text is always textContent
icon('check')  icon('play', 24)               // names: see #/kit
marker(rec)    marker({ mood: 'ask', shape: 'people' }, 40)     // silhouette + sign + color per state

button({ label: 'Save names', kind: 'primary', onClick })       // primary | tonal (default) | text | danger | mood; icon, end, large, wide, disabled
iconButton({ icon: 'trash', label: 'Delete', cls: 'bin' })      // the label is the name and the tooltip. bin: red only under the pointer
flash(btn, 'Copied')                                            // the label changes for a moment, the width stays
confirmIn(btn, { question: 'Delete Weekly sync?', yes: 'Delete', no: 'Keep', onYes })   // asks in place, focus on Keep

tabs({ label: 'Parts', value: 'a', items: [{ id: 'a', label: 'Not sure', count: 3 }], onChange, kind: 'segment' })   // default kind: a line
chip({ label: 'Mara', selected: true, onClick })                // toggle. dashed: suggested, not chosen. small, count, onRemove. No onClick: a quiet label
toggle({ label: 'Join into one recording', on: true, onChange })   check({ label, on, onChange })
field({ label: 'Title', value, onInput, onEnter, help, placeholder, icon, end: button({ label: 'Answer' }) })   // rows: 6 makes a textarea. el.control is the input
select({ label: 'Language', value, options: ['Dutch', ['en', 'English']], onChange })

voice('Out of breath.')   voice('All told.', true)              // her line; large on a stage
notice({ mood: 'ask', text: 'The text is older than your last change.', actions: [button({ label: 'Write it again', kind: 'text' })] })      // one line
notice({ mood: 'trouble', shape: 'mark', title, line, text, note, actions })                                                                 // a block. line is her voice
prose(store.output(rec))                                        // a finished text
heading('3 questions for you', '1 of 3')                        // h2 with something at the right
listRow({ lead, title, text, end, onClick })                    // 64 high, hairlines between
actionBar({ status, actions })                                  // status left, way on right; primary last
clip({ label: 'Guest-1', seconds: 6, seed: 3, large, onPlay, onStop, onLevel: ctx.fairy.hear })   // play + wave. c.play and c.wave can stand apart; c.start(), c.stop()
avatar('Bram', 40)   perch(40)   skeleton(4)
```

Dates come from `when()`, `groups()`, `rowTime()` and `minutes()` in js/data.js. Never format one yourself.

## 4. Type, space, shape

| Token | Size | For |
|---|---|---|
| `--hero` | 66/68 serif, phone 46/49 | sign in only |
| `--h1` | 33/40 serif, phone 27/33 | one per screen |
| `--h2` | 22/28 serif, phone 21/27 | parts of a text, the question of a screen |
| `--h3` | 16/24 sans 600 | small heads in a side column |
| `--read` | 17/28 | text you read, max 640 wide |
| `--ui`, `--ui-strong` | 16/24 | controls, rows |
| `--meta`, `--caption` | 14/20, 13/18 | second lines; numbers |
| `--voice`, `--voice-l` | 19/26, 26/34 serif italic | her, and nobody else |

Use them as `font: var(--meta)`. **Serif is what is written, italic serif is what she says, sans is what you use.** A button, a row title or an error is never serif.

Space: `--s1`..`--s8` = 4 8 12 16 24 32 48 72. Inside a thing 8 to 12, between things 16 to 24, between parts 28 to 40. Radius: `--r-control` 12 (buttons, fields), `--r-block` 16, `--r-pane` 22, chips and play buttons round. Every target 44 px (a smaller look gets a `::before` with negative inset).

## 5. The fairy: rules for seats

1. One fairy, one seat at a time. Call `ctx.seat()` in every render and each time the next thing changes. The last call in a turn wins. A screen that says nothing sends her home (on the wordmark; on other phone pages beside the profile).
2. **Give her a `perch()`**: an empty place in your layout, so that she never covers text or a control and nothing moves when she comes or goes. Sizes: 40 beside a row, title or button; 88 on a stage; 28 in tight places (`perch(28)` and `{ size: 28 }`; give the same number twice). Keep the perch in the layout also when she is elsewhere.
3. Without room for a perch: `seat(card)` puts her on the top edge of that element, where it is most empty; the card catches her light. Good for a card or a button with free space above it. Not for a row in a tight list.
4. The mood is the state, not a decoration: rest (nothing to do), listen (audio in or playing), think (correcting, writing), ask (needs you), done (a moment, then rest), trouble, sleep. The same mood colors the marker, the strip and the notice. Use `info(rec).mood`.
5. A sequence is a series of seats: answer a question → `ctx.fairy.act('nod')`, then `seat(nextPerch, 'ask')`; after the last one `seat(barPerch, 'ask')`. She flies, the eye follows.
6. done lasts at most 5 s: `ctx.later(() => ctx.seat(null), 4600)`.
7. A sound plays: `seat(perchOfThatVoice, 'listen')` in onPlay, back in onStop, `onLevel: ctx.fairy.hear`.
8. She never holds anything up: no action waits for her, no text appears because she arrived.
9. She hides by herself when her perch scrolls out of sight, and dims behind an open menu.

## 6. Color, surface, motion

- One `primary` per view. Gold is hers and "needs you", never a button. Selected is tint + line or check (`--pick`, `--pick-line`), never filled.
- `data-mood="ask"` on an element gives it `--m-ink` (text), `--m-tint` (ground), `--m-light` (lines and decoration, **never text**). A mood always has a word and a shape beside its color.
- `--tone`, `--tone-2`, `--tone-3`: a tonal thing, hover, pressed. On the paper ground they are lighter paper, on a sheet they are a wash of ink; you do not have to think about it. On a sheet of your own that is not a pane, a menu or a dialog: prefer no box at all.
- Surfaces separate by tone and space. A line (`--hairline`) only between rows. No card in a card, no border around a group.
- The ground (stars, paper) is drawn by js/backdrop.js. No star comes near text. Do not add your own.
- Motion: `--t-press` 90, `--t-fast` 140, `--t-move` 240 ms, `--ease`, `--spring` for what you press. New content gets the class `enter` with `--dx` or `--dy` (max 20 px). Never animate a target's place, text opacity below .25, or anything in a loop. Still version and reduced motion switch all of it off; check `?still=1`.
- Widths: `@container app (width < 700px)` for phone against desktop, `@container pane (width < 620px)` for room in the pane. Never `@media (width)`.

## 7. The store (js/data.js)

`recordings, get(id), needs(), next(except), visible(), output(rec), typeName(rec)`; `questions, voices, doubts, corrections, transcript, types, users, requests, settings, people, tags, uploads, filter, selected (a Set)`.
Change a recording with `const undo = store.update(id, { state: 'Finalizing' })` or `store.remove(id)`; both give the undo for the toast. Add with `store.add({ title, state: 'Queued' })`. Change anything else directly, then `store.emit()`.
`info(rec)` gives `{ mood, shape, word, line, voice, step, screen, needs }`. `STEPS` are the five step names. "Now" is fixed: Wed 23 Dec 2026, 14:20 (`now()`).
A recording is reset when you pick its screen in the demo bar. The scenes `empty` and `notoken` are set by the route.

## 8. Words

First person only in `voice()`, one short line. Buttons say what happens ("Save names", not "OK"). Errors are plain and give the way out. The five steps: Listen, Write it down, Correct, Who is who, Write it up. "You can leave. I keep working."

## 9. Before you say it is ready

Desktop 1440, 1024 and phone 390, light and dark. One filled button. She sits beside the next step and covers nothing. Keyboard: Tab order, a ring on everything, Escape closes. No page error. `document.getAnimations()` is empty at rest. All targets 44. Nothing wider than the frame.

## Added in the last round
- `ctx.hold(element, mood, { wait, ms })`: a moment of her own. What calls `ctx.seat()` meanwhile waits, and the last call wins when the moment is over. `ctx.free(f)` runs `f` now, or when that moment ends. Used when the last recording that needed you is answered.
- `ctx.fits(place)`: true when there is room for her behind a title, before the edge and before the buttons in that row.
- `ctx.tidy()`: writes the address again after a screen removed one of its parameters.
- `data-air` on an element: she may fly through it. Used for the page that has only strokes.
- `done` celebrates by itself. Do not add `act: 'celebrate'`.
- In the bar of a phone her `perch()` takes room only while she sits there.
- A page without a list puts its bar in the sheet: `bar.classList.add('sheet-bar')`, as the last child of `.page-sheet` or `.set-sheet`.
- On a phone "home" is the end of the page title. In the list it is the wordmark.
