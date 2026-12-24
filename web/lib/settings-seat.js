// Where the fairy sits on Settings: at a trial that is written, or in Connections at the one that is tested, then at the one that just works, else at one that needs you.
const BUSY = { speech: 'listen', claude: 'think', trial: 'think' }; // she listens with her ears and thinks with her voice
const DONE_MS = 4600;

/** `rows`: [{ id, state }]. `done`: the id of the row whose test just passed. Returns { row, mood }, or null: she goes home. */
export function seatFor(rows, done = null) {
  const at = (row, mood) => row && { row, mood };
  const testing = rows.find((r) => r.state === 'testing');
  return at(testing, BUSY[testing?.id]) || at(rows.find((r) => r.id === done && r.state === 'ok'), 'done')
    || at(rows.find((r) => r.state === 'missing'), 'ask') || at(rows.find((r) => r.state === 'rejected'), 'trouble') || null;
}

/** Gives update(). `rows()` reads the rows on screen; `seat(row, mood)` moves her, with no row to her home. */
export function seatKeeper(rows, seat) {
  const was = new Map();
  let done = null, timer;
  function update() {
    const list = rows();
    for (const r of list) {
      if (r.state === 'ok' && was.get(r.id) === 'testing') {
        done = r.id;
        clearTimeout(timer);
        timer = setTimeout(() => { done = null; update(); }, DONE_MS);
      }
      was.set(r.id, r.state);
    }
    const next = seatFor(list, done);
    seat(next?.row ?? null, next?.mood ?? 'rest');
  }
  return update;
}
