// Several selected: the bar under the list, and the parts People, Tag and Delete that open beside it (a sheet on a phone). Owner: area "list".
import { h, fill, icon, iconButton, button, chip, field } from './kit.js';
import { info } from './data.js';
import { facet, plural, statusOf } from './listing.js';
import { ctx } from './app.js';

const MANY = 12;
// Not converted yet: these have no sound to join.
const RAW = ['AwaitingDetails', 'Uploading', 'Queued', 'Converting'];
const KIND = {
  people: { title: 'Add people', intro: 'Who was there? I add them to every recording you selected.', field: 'Another name', same: (a, b) => a.toLowerCase() === b.toLowerCase(), apply: (c, n) => `Add ${c.length === 1 ? c[0] : `${c.length} people`} to ${plural(n)}`, told: (c, n) => `${c.length === 1 ? c[0] : `${c.length} people`} added to ${plural(n)}.` },
  tags: { title: 'Add a tag', intro: 'Pick a tag, or make a new one.', field: 'New tag', same: (a, b) => a === b, apply: (c, n) => `Tag ${plural(n)} with ${c.length === 1 ? c[0] : `${c.length} tags`}`, told: (c, n) => `Tagged ${plural(n)}.` },
};

export function createBulk({ store, shown, clear, rowOf }) {
  const chosen = () => shown().filter((r) => store.selected.has(r.id));
  /** Changes many at once, tells it, and gives the selection back with Undo. */
  function change(list, patch, text) {
    const old = list.map((r) => [r, JSON.parse(JSON.stringify(Object.fromEntries(Object.keys(patch(r)).map((k) => [k, r[k] ?? null]))))]), ids = [...store.selected]; for (const r of list) Object.assign(r, patch(r)); clear();
    ctx.toast(text, { undo: () => { for (const [r, o] of old) Object.assign(r, o); for (const id of ids) store.selected.add(id); store.emit(); } });
  }
  const now = () => new Date().toISOString();
  function processed() { const l = chosen().filter((r) => statusOf(r) === 'done'); change(l, () => ({ processedAt: now() }), `${plural(l.length)} processed.`); }
  function download() { const l = chosen().filter((r) => r.state === 'Done'), left = store.selected.size - l.length; ctx.toast(`${l.length === 1 ? 'One text is' : `${l.length} texts are`} in your downloads.${left ? ` ${left} ${left === 1 ? 'has' : 'have'} no text yet.` : ''}`); }
  function join() {
    const l = chosen(), raw = l.filter((r) => RAW.includes(r.state)); if (l.length < 2) return ctx.toast('Select two or more to join.');
    if (raw.length) return ctx.toast(`${raw[0].title} is not ready to join. Try again in a moment.`);
    const last = [...l].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt)), all = (k) => [...new Set(last.flatMap((r) => r[k]))], back = store.remove(l.map((r) => r.id));
    const made = store.add({ title: last[0].title, recordedAt: last[0].recordedAt, state: 'Correcting', people: all('people'), tags: all('tags'), minutes: last.reduce((n, r) => n + r.minutes, 0), parts: l.reduce((n, r) => n + (r.parts ?? 1), 0) });
    store.recordings.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)); clear(); setTimeout(() => { const e = rowOf(made.id); e?.scrollIntoView({ block: 'nearest' }); e?.classList.add('arrived'); }, 30);
    ctx.toast(`${l.length} recordings are one now.`, { undo: () => { store.remove(made.id); back(); } }); if (l.some((r) => r.id === ctx.params.id)) ctx.open(made);
  }

  /** A part beside the list, or a sheet. */
  function part(title, content, foot, anchor, o = {}) {
    if (ctx.narrow()) return ctx.sheet({ title, content, foot, onClose: o.onClose });
    const el = h('section.sheet.part-sheet', { role: 'dialog', 'aria-label': title }, h('div.sheet-head', h('h2', title), iconButton({ icon: 'close', label: 'Close', onClick: () => close() })), h('div.sheet-body', { 'data-scroll': '' }, content), h('div.sheet-foot', foot));
    const close = ctx.layer(el, { place: 'beside-bar', onClose: () => { anchor.setAttribute('aria-expanded', 'false'); o.onClose?.(); } }); anchor.setAttribute('aria-expanded', 'true'); return close;
  }
  function labels(kind, anchor) {
    const k = KIND[kind], picked = [], made = []; let draft = '';
    const known = () => [...made, ...facet(store, kind).map((x) => x[0]), ...(kind === 'people' ? store.people : store.tags).map((x) => x.name)].filter((v, i, a) => a.findIndex((w) => k.same(v, w)) === i);
    const has = (v) => picked.some((c) => k.same(c, v)), flip = (v) => { const i = picked.findIndex((c) => k.same(c, v)); i < 0 ? picked.push(v) : picked.splice(i, 1); paint(); };
    const take = (text) => { const v = text.trim(); if (!v) return; const there = known().find((x) => k.same(x, v)); if (!there) made.unshift(v); if (!has(v)) picked.push(there ?? v); draft = ''; input.control.value = ''; paint(); };
    const add = button({ label: 'Add', kind: 'text', onClick: () => { take(input.control.value); input.control.focus(); } }), input = field({ label: k.field, onInput: (v) => { const bits = v.split(','); if (bits.length > 1) { for (const b of bits.slice(0, -1)) take(b); input.control.value = bits.at(-1).trimStart(); } draft = input.control.value; paint(); }, onEnter: take, end: add });
    const names = h('div.row', { role: 'group', 'aria-label': k.title }), on = h('div.on-them'), note = h('p.meta', { hidden: true }, 'I will ask who is who where I do not know a voice.'), apply = button({ label: '', kind: 'primary', wide: true, onClick: () => { const c = [...picked], l = chosen(); close(); for (const v of c) if (!(kind === 'people' ? store.people : store.tags).some((x) => k.same(x.name, v))) (kind === 'people' ? store.people : store.tags).push({ name: v, count: 0 }); change(l, (r) => ({ [kind]: [...r[kind], ...c.filter((v) => !r[kind].some((x) => k.same(x, v)))] }), k.told(c, l.length)); } });
    function paint() {
      const l = chosen(), all = known(), t = draft.trim().toLowerCase(), few = all.filter((v) => (!t || v.toLowerCase().includes(t))).slice(0, MANY), a = document.activeElement, at = names.contains(a) ? a.querySelector('span')?.textContent : null; for (const v of picked) if (!few.some((x) => k.same(x, v))) few.push(v); // what you chose never hides
      fill(names, few.map((v) => chip({ label: v, selected: has(v), small: true, onClick: () => flip(v) }))); if (at) [...names.children].find((c) => c.querySelector('span').textContent === at)?.focus();
      const count = new Map(); for (const r of l) for (const v of r[kind]) count.set(v, (count.get(v) ?? 0) + 1); on.hidden = !count.size;
      fill(on, h('h3', 'On these now'), h('div.row', [...count].map(([v, n]) => { const c = chip({ label: n === l.length ? v : `${v}, on ${n}`, onRemove: () => { const those = l.filter((r) => r[kind].includes(v)); close(); change(those, (r) => ({ [kind]: r[kind].filter((x) => x !== v) }), `${v} taken off ${plural(those.length)}.`); } }); c.querySelector('button').setAttribute('aria-label', `Take ${v} off ${plural(n)}`); return c; })));
      note.hidden = kind !== 'people' || !l.some((r) => r.state === 'Done' && r.unknown); apply.disabled = !picked.length; apply.querySelector('span').textContent = picked.length ? k.apply(picked, l.length) : 'Choose first'; add.style.visibility = draft.trim() ? '' : 'hidden';
    }
    paint(); const close = part(k.title, h('div.part', h('p', k.intro), names, input, on, note), apply, anchor);
  }
  function del(anchor) {
    const l = chosen(), one = l.length === 1, keep = button({ label: one ? 'Keep it' : 'Keep them', 'data-focus': '', onClick: () => close() });
    const yes = button({ label: one ? 'Delete it' : `Delete ${l.length}`, kind: 'danger', onClick: () => { const ids = l.map((r) => r.id), here = ids.includes(ctx.params.id); close(); const back = store.remove(ids); clear(); ctx.toast(`${plural(ids.length)} deleted.`, { undo: () => { for (const id of ids) store.selected.add(id); back(); } }); if (here && !ctx.narrow()) ctx.next(); } });
    const close = part(one ? 'Delete this recording?' : `Delete these ${l.length} recordings?`, h('div.part', h('p', 'The audio, the transcript and the text go too.'), h('ul.names', l.slice(0, 6).map((r) => h('li', r.title)), l.length > 6 && h('li.meta', `and ${l.length - 6} more`))), [keep, yes], anchor); keep.focus({ preventScroll: true });
  }

  /** The bar. An action that does not count for all shows for how many it does. */
  function bar() {
    const l = chosen(), n = l.length, some = (k) => k && k < n ? h('span.of', String(k)) : null, done = l.filter((r) => statusOf(r) === 'done').length, text = l.filter((r) => r.state === 'Done').length;
    const act = (i, label, onClick, { k = n, why, cls = '', opens } = {}) => { const b = h('button.act', { class: cls, disabled: !k, title: why, 'aria-label': `${label}${k && k < n ? `, ${k} of ${n}` : ''}`, 'aria-haspopup': opens ? 'dialog' : null, onclick: () => onClick(b) }, h('span.i', icon(i), some(k)), h('span.l', label)); return b; };
    return h('div.bulk-bar', { role: 'toolbar', 'aria-label': `${n} selected` }, act('people', 'People', (b) => labels('people', b), { opens: true }), act('tag', 'Tag', (b) => labels('tags', b), { opens: true }), act('check', 'Processed', processed, { k: done, why: done ? (done < n ? `${done} of ${n} are finished` : null) : 'None of these is finished and open' }), act('join', 'Join', join, { k: n > 1 ? n : 0, why: n > 1 ? null : 'Select two or more' }),
      act('download', 'Download', download, { k: text, why: text ? (text < n ? `${text} of ${n} have a text` : null) : 'None of these has a text yet' }), act('trash', 'Delete', del, { cls: 'bin', opens: true }));
  }
  return { bar };
}
