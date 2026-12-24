// Tatl listens. She stands on the step line at the step she is at: sound flows in from the right, words go out at the left. Under it, what you can tell her meanwhile.
import { h, voice, chip, field } from '../kit.js';
import { info } from '../data.js';
import { goOn, progress, follow, frames, gone, head, stepLine, stepOf, stream, picker, topPeople, topTags, know } from '../work.js';

const LISTENING = 11; // seconds, for a recording that the story put here and that nothing moves on

export default {
  route: 'progress', title: 'Listening', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id }) {
    const { store } = ctx, rec = store.get(id); if (!rec) return gone(root, ctx);
    goOn(store, rec, rec.id === 'work' ? { ms: 19000, from: 0.12 } : undefined);
    const line = stepLine(ctx, rec, { room: 116, seat: 88 }), say = h('div.stage-say'), stage = h('section.work-stage', { 'data-mood': 'listen', 'aria-label': 'What I do now' }, line, say); let shown = '', still = 0;
    const part = () => progress(rec) ?? (rec.state === 'Transcribing' ? Math.min(0.97, still / LISTENING) : 0);
    const step = () => rec.state === 'Transcribing' && part() > 0.8 ? 1 : stepOf(rec);
    const paint = () => {
      const p = part(), n = step(), up = rec.state === 'Uploading', key = `${rec.state}${n}`;
      const whole = { Uploading: p * 0.2, Queued: 0.2, Converting: 0.2 + p * 0.06 }[rec.state] ?? (n ? (p - 0.8) / 0.2 : 0.26 + p / 0.8 * 0.74);
      if (line.set(n, whole)) { ctx.seat(line.perch, 'listen', { size: 88 }); ctx.later(() => ctx.fairy.lookAt(n ? null : line), 1500); }
      if (key !== shown) { shown = key; say.replaceChildren(voice(n ? 'Got it. Now I write it down.' : info(rec).voice, true), h('p.meta', up ? h('span', { role: 'progressbar', 'aria-label': 'Upload', 'aria-valuemin': 0, 'aria-valuemax': 100 }, 'Uploading ', h('b.up'), '. ') : null, up && !('SyncManager' in window) ? 'Keep Tatl open until the upload is done.' : 'You can leave. I keep working.')); }
      if (up) { const n = Math.round(p * 100), b = say.querySelector('.up'); b.textContent = `${n}%`; b.parentElement.setAttribute('aria-valuenow', n); } // a number to look up, not to read out all the time
    };
    head(root, ctx, rec); root.append(stage, details(ctx, rec));
    paint(); stream(ctx, line, { onLevel: ctx.fairy.hear, ended: () => step() > 0 });
    let next = 0; frames(ctx, (t) => { still = t; if (t > next) { next = t + 0.12; paint(); } });
    follow(ctx, rec, 'progress', root, { changed: paint });
  },
};

/** While she listens: who was there, tags, type. Saved at once. */
function details(ctx, rec) {
  const { store } = ctx, set = (patch) => { Object.assign(rec, patch); store.emit(); }, people = [...rec.people], tags = [...rec.tags], types = h('div.row', { role: 'radiogroup', 'aria-label': 'Type' });
  const paint = () => types.replaceChildren(...store.types.map((t) => { const c = chip({ label: t.name, selected: rec.typeId === t.id, onClick: () => { set({ typeId: rec.typeId === t.id ? null : t.id }); paint(); types.querySelector(`[data-id=${t.id}]`).focus({ preventScroll: true }); } }); c.dataset.id = t.id; return c; })); paint();
  return h('section.w-meanwhile', { 'data-move': '' }, h('h2', 'While I listen, tell me who was there'),
    picker({ label: 'People', known: topPeople(store), value: people, onChange: (v) => { know(store, 'people', v); set({ people: [...v] }); } }),
    h('div.w-two', picker({ label: 'Tags', known: topTags(store, 3), value: tags, add: 'Add a tag', say: 'Tag', onChange: (v) => { know(store, 'tags', v); set({ tags: [...v] }); } }), h('div.picker', h('h3', 'Type'), types)),
    field({ label: 'Title', value: rec.title, cls: 'short', onInput: (v) => { if (v.trim()) set({ title: v.trim() }); } }));
}
