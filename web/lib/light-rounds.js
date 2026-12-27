// The rounds of the fairy along the working recordings of the home list (#909). Pure: the caller gives the rows and the time.

export const QUIET_MS = 20000; // without news of the server for this long, she stops working, as on the stage
export const STAY_MS = [6000, 12000];
export const VISIT_EVERY_MS = 25000, VISIT_MS = 5000; // from Start, a short round to the work
export const DONE_MS = 800; // her short "done" at a row that finished: she leaves within a second
export const BURST_MS = 2000, REST_MS = 3500, SETTLE_MS = 900; // she works, then rests; SETTLE_MS: after she came

const EASE_MS = 200, REACH = 12;
const ease = (t) => Math.max(0, Math.min(1, t / EASE_MS, (BURST_MS - t) / EASE_MS));

/** Her place in a stroke of writing, t ms after the burst began: to and fro, like a hand. */
export const stroke = (t) => ({ x: REACH * ease(t) * Math.sin(t / 72), y: -1.5 * ease(t) * Math.abs(Math.sin(t / 36)) });

/** How much she hears, 0 to 1, t ms after the burst began. */
export const voice = (t) => ease(t) * (0.3 + 0.35 * Math.abs(Math.sin(t / 130) * Math.sin(t / 410)));

/**
 * Where she goes next. rows: the rows of the list from top to bottom as { id, mood, done, seen }; mood is 'listen' or 'think' while the
 * recording is worked on, else null; seen: her place in the row is in sight. start: Start wants her. heardAt: the last news of the server.
 * Returns { id, mood, wake }: id null means no row (Start or home), wake is the time to ask again, or null.
 */
export function createRounds({ random = Math.random } = {}) {
  let at = null, last = null, until = 0, visitAt = 0, doneUntil = 0;

  function after(rows, candidates) {
    const from = rows.findIndex((r) => r.id === last);
    return candidates.find((r) => rows.indexOf(r) > from) ?? candidates[0];
  }

  function go(row, end, now, quietAt) {
    at = last = row.id;
    until = end;
    return { id: row.id, mood: row.mood, wake: Math.min(until, quietAt) };
  }

  function none(wake) {
    at = null;
    doneUntil = 0;
    return { id: null, mood: null, wake };
  }

  return {
    get at() { return at; },
    next({ rows, start = false, selecting = false, heardAt = null, still = false }, now) {
      const quietAt = heardAt === null ? 0 : heardAt + QUIET_MS;
      const news = !selecting && now < quietAt;
      const here = rows.find((r) => r.id === at);
      if (news && !still && here?.done && here.seen) {
        doneUntil ||= now + DONE_MS;
        if (now < doneUntil) return { id: at, mood: 'done', wake: doneUntil };
      }
      doneUntil = 0;
      const candidates = news ? rows.filter((r) => r.mood && r.seen) : [];
      if (!candidates.length) {
        visitAt = 0;
        return none(null);
      }
      const stays = candidates.find((r) => r.id === at);
      if (still) {
        visitAt = 0;
        return start ? none(quietAt) : go(candidates[0], quietAt, now, quietAt);
      }
      if (!start) {
        visitAt = 0;
        if (stays && now < until) return go(stays, until, now, quietAt);
        const stay = STAY_MS[0] + random() * (STAY_MS[1] - STAY_MS[0]);
        return go(after(rows, candidates), now + stay, now, quietAt);
      }
      // Start keeps her. `visitAt` is when the next round begins; a round runs while `at` is a row.
      if (!visitAt) {
        visitAt = now + VISIT_EVERY_MS;
        return none(Math.min(visitAt, quietAt));
      }
      if (stays && now < until) return go(stays, until, now, quietAt);
      if (now >= visitAt) {
        visitAt = now + VISIT_EVERY_MS;
        return go(after(rows, candidates), now + VISIT_MS, now, quietAt);
      }
      return none(Math.min(visitAt, quietAt));
    },
  };
}
