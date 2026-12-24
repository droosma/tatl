// The daily start. On a desktop the next thing is open beside the list; on a phone the list is the page and she sits on the strip.
import { h, voice, perch, skeleton, listRow, marker, icon } from '../kit.js';
import { info, when, now } from '../data.js';
import { shown, statusOf } from '../listing.js';
import { nothingYet } from '../empty.js';
import { load } from './index.js';

const got = {}; let landed = false; // landed: the first time you come in, she starts at home and flies to the next thing
export function render(root, ctx, params) {
  const { store, list } = ctx, none = !store.recordings.length, phone = ctx.narrow(); let wanted = null, busy = store.selected.size > 0;
  ctx.onChange(() => { if (none !== !store.recordings.length || (params.id && !phone && !store.get(params.id))) { delete params.id; return ctx.refresh(); } if (busy !== store.selected.size > 0) { busy = !busy; settle(); } else if (phone) settle(); });
  /** Selecting is your work, not hers: she goes home. After it she is back where she was. */
  const settle = () => { if (busy) return ctx.seat(null); if (phone && !none) { const n = store.needs().length; return ctx.seat(list.stripPerch(), n ? 'ask' : 'rest'); } wanted ? ctx.seat(...wanted) : ctx.seat(null); };

  list.home = settle; ctx.onLeave(() => { list.home = null; });

  if (none) { // on a phone the list column shows it
    root.append(h('h1.vh', 'Recordings')); const own = phone ? { perch: list.body.querySelector('.nothing-yet .perch') } : nothingYet(ctx, 'desk'); if (!phone) root.append(own.el); return ctx.seat(own.perch, 'rest', { size: phone ? 104 : 120, act: 'greet' });
  }
  if (phone) { root.append(h('h1.vh', 'Recordings')); settle(); return; }

  // The next thing, by itself: the newest that needs you, else the newest text you have not read. ?open=none after Escape.
  if (params.open !== 'none' && !params.id) params.id = store.next()?.id;
  const rec = params.open !== 'none' && store.get(params.id); list.update();
  if (!rec) return day(root, ctx, (...a) => { wanted = a; busy ? ctx.seat(null) : ctx.seat(...a); });
  const name = info(rec).screen, mod = got[name];
  if (mod === undefined) { let here = true; ctx.onLeave(() => { here = false; }); root.append(h('h1.vh', rec.title), skeleton(5)); load(name).then((m) => { got[name] = m.mod ?? null; if (here) ctx.refresh(); }); return; }
  if (!mod) return day(root, ctx, (...a) => ctx.seat(...a));
  const inner = Object.create(ctx); inner.seat = (...a) => { wanted = a; if (busy) return ctx.seat(null); if (landed) return ctx.seat(...a); ctx.seat(null); landed = true; ctx.later(() => { if (!busy) ctx.seat(...wanted); }, 650); };
  root.classList.add(`view-${name}`); mod.render(root, inner, params);
}
export default { route: 'home', title: 'Recordings', area: 'Recordings', layout: 'split', list: true, render };

/** Nothing is open: the day in a few lines. Each one goes to its rows. */
function day(root, ctx, seat) {
  const sum = () => ctx.store.recordings.map((r) => statusOf(r) + r.title).join(), was = sum(); ctx.onChange(() => sum() !== was && ctx.refresh());
  const { store, list } = ctx, at = store.recordings.map(statusOf), n = (s) => at.filter((x) => x === s).length, needs = n('needs'), working = n('working'), read = n('done'), told = !needs && !working && !read;
  const slot = perch(88), to = (states) => () => { Object.assign(store.filter, { tab: states[0] === 'needs' ? 'needs' : 'open', states: states[0] === 'needs' ? [] : states }); if (states[0] === 'needs' || states[0] === 'done') { const r = shown(store)[0]; store.emit(); return r && ctx.open(r); } store.emit(); };
  const row = (mood, shape, k, title, text, states) => k ? listRow({ lead: marker({ mood, shape }, 40), title, text, end: icon('next'), onClick: to(states) }) : null, name = (s) => store.recordings.filter((r) => statusOf(r) === s).map((r) => r.title).join(', ');
  root.append(h('div.day-page', told && h('div.stage', { 'data-mood': 'rest' }, slot), h('h1', new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(now()).replace(',', '')), voice(told ? 'All told. Nothing left to read.' : needs || read ? 'Pick a recording. I read it to you here.' : 'I am at work. There is nothing for you to do.'),
    h('div.day-rows', row('ask', 'question', needs, needs === 1 ? '1 needs you' : `${needs} need you`, name('needs'), ['needs']), row('listen', 'bars', working, `${working} on ${working === 1 ? 'its' : 'their'} way`, name('working'), ['working']), row('done', 'check', read, `${read} to read`, name('done'), ['done']), row('trouble', 'mark', n('failed'), `${n('failed')} failed`, name('failed'), ['failed']))));
  needs ? seat(list.stripPerch(), 'ask') : told ? seat(slot, 'rest', { size: 88 }) : seat(null);
}
