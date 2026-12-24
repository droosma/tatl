// What I write: the list of types, and one editor at a time with a trial. A section of Settings with its own address.
import { h, button, iconButton, icon, perch, field, select, confirmIn, listRow, voice, prose, actionBar } from '../kit.js';
import { when } from '../data.js';
import { settingsFrame, recordings } from './settings.js';

/* What you typed and did not save stays until you save it or put it back, also when you leave. A trial goes on as well. */
const drafts = new Map(); let trial = null;
const FRESH = { name: '', prompt: '', says: '' }, pick3 = ({ name, prompt, says }) => ({ name, prompt, says: says ?? '' }), same = (a, b) => a.name === b.name && a.prompt === b.prompt && a.says === b.says;
const first = (t) => t.split(/(?<=[.!?])\s|\n/)[0];

export default {
  route: 'types', title: 'What I write', area: 'Account', layout: 'page', group: 'settings',
  back: (ctx, p) => p.type ? ['types'] : ctx.size() === 'phone' ? ['settings'] : ['home'],
  render(root, ctx, { type }) { const t = type === 'new' ? { id: 'new', ...FRESH } : ctx.store.types.find((x) => x.id === type); t ? editor(root, ctx, t) : list(root, ctx); },
};

function list(root, ctx) {
  const { store } = ctx, body = settingsFrame(root, ctx, 'types');
  const row = (t) => { const d = drafts.get(t.id); return listRow({ title: (d?.name || t.name) || 'A new type', text: d ? h('span.unsaved', { 'data-mood': 'ask' }, 'Not saved yet') : first(t.prompt), end: icon('next'), onClick: () => ctx.go('types', { type: t.id }) }); };
  body.append(h('p.set-lead', 'Each type is a kind of text that I can make from a recording.'), h('div.type-list', store.types.map(row), drafts.has('new') ? row({ id: 'new', ...FRESH }) : listRow({ lead: h('span.type-plus', icon('plus')), title: 'Add a type', onClick: () => ctx.go('types', { type: 'new' }), cls: 'type-add' })));
  ctx.seat(null);
}

function editor(root, ctx, t) {
  const { store } = ctx, isNew = t.id === 'new', saved = pick3(t), d = drafts.get(t.id) ?? { ...saved }, phone = ctx.size() === 'phone';
  const body = settingsFrame(root, ctx, 'types', { title: t.name || 'A new type', end: !phone && button({ label: 'All types', icon: 'back', kind: 'text', onClick: () => ctx.go('types') }) }), errors = {};
  const touch = (k) => (v) => { d[k] = v; same(d, saved) ? drafts.delete(t.id) : drafts.set(t.id, d); if (errors[k]) { errors[k].textContent = ''; } bar(); if (k === 'name') says.control.placeholder = `Writing ${v || 'it up'}`; };
  const err = (k) => (errors[k] = h('p.set-error', { role: 'alert' }));
  const name = field({ label: 'Name', value: d.name, maxlength: 60, placeholder: 'Meeting', onInput: touch('name') }), prompt = field({ label: 'What should be in it?', value: d.prompt, rows: phone ? 9 : 8, maxlength: 20000, placeholder: 'Which parts do you want, and what matters most?', help: 'I always add my own rules: language, accuracy and questions.', onInput: touch('prompt') }), says = field({ label: 'What I say while I write', value: d.says, maxlength: 80, placeholder: `Writing ${d.name || 'it up'}`, onInput: touch('says') });
  body.append(h('div.type-form', name, err('name'), prompt, err('prompt'), says), tryIt());

  function bar() {
    const dirty = !same(d, saved), waits = store.recordings.filter((r) => r.typeId === t.id && !['Done', 'Failed'].includes(r.state)).length;
    const erase = (btn) => { if (waits) { status.textContent = `${recordings(waits)} still ${waits === 1 ? 'waits' : 'wait'} for this type. It cannot go yet.`; return ctx.fairy.act('shake'); } confirmIn(btn, { question: `Delete ${t.name}?`, onYes: () => { const at = store.types.indexOf(t); store.types.splice(at, 1); drafts.delete(t.id); store.emit(); ctx.go('types'); ctx.toast(`${t.name} is deleted. Finished texts stay.`, { undo: () => { store.types.splice(at, 0, t); store.emit(); ctx.refresh(); } }); } }); };
    const copy = () => { const c = { ...pick3(t), id: `T${Date.now()}`, name: `${t.name} copy`.slice(0, 60), used: 0 }; store.types.splice(store.types.indexOf(t) + 1, 0, c); store.emit(); ctx.go('types', { type: c.id }); ctx.toast(`Copied. This is ${c.name}.`); };
    const back = () => { drafts.delete(t.id); isNew ? ctx.go('types') : ctx.refresh(); }, status = h('span', dirty ? 'Not saved yet. It stays here until you save.' : '');
    if (bar.dirty === dirty) return; bar.dirty = dirty; // only when it changes: the button under your finger stays the same button
    const save = button({ label: 'Save', kind: 'primary', disabled: !dirty, onClick: keep }), more = iconButton({ icon: 'more', label: 'More', onClick: () => ctx.menu(more, [{ label: 'Make a copy', icon: 'copy', onClick: copy }, { label: 'Delete', icon: 'trash', danger: true, onClick: () => erase(more) }]) });
    const foot = actionBar({ status, actions: [
      !isNew && (phone ? more : [button({ label: 'Delete', kind: 'text', cls: 'quiet-danger', onClick: (e) => erase(e.currentTarget) }), button({ label: 'Make a copy', kind: 'text', onClick: copy })]),
      (dirty || isNew) && button({ label: isNew ? 'Cancel' : 'Undo changes', kind: 'text', onClick: back }), save].flat().filter(Boolean) }); if (phone) return ctx.bar(foot); foot.classList.add('sheet-bar'); body.parentElement.querySelector(':scope > .sheet-bar')?.remove(); body.after(foot); // in the sheet, as on a recording
  }
  function keep() {
    const v = { name: d.name.trim(), prompt: d.prompt.trim(), says: d.says.trim() }; errors.name.textContent = v.name ? '' : 'Give it a name.'; errors.prompt.textContent = v.prompt ? '' : 'Write what should be in it.';
    if (!v.name) return name.control.focus(); if (!v.prompt) return prompt.control.focus();
    drafts.delete(t.id); let id = t.id; if (isNew) { id = `T${Date.now()}`; store.types.push({ id, ...v, used: 0 }); if (trial?.type === 'new') trial.type = id; } else Object.assign(t, v);
    store.emit(); ctx.toast(`${v.name} is saved.`); ctx.fairy.act('nod'); isNew ? ctx.go('types', { type: id }, { replace: true }) : ctx.refresh();
  }
  bar();

  /* ---------- try it: a finished recording with the text in the field, saved or not ---------- */
  function tryIt() {
    const done = store.recordings.filter((r) => r.state === 'Done'), spot = perch(40), out = h('div.trial-out', { 'aria-live': 'polite' }); if (!done.length) { ctx.seat(null); return h('section.trial', h('h2', 'Try it'), h('p.meta', 'You need one finished recording for this.')); }
    let rec = done[0].id; const go = button({ label: 'Try it', cls: 'trial-go', onClick: () => { if (!d.prompt.trim()) { errors.prompt.textContent = 'Write what should be in it.'; return prompt.control.focus(); } const r = store.get(rec); trial = { type: t.id, title: r.title, says: d.says.trim() || `Writing ${d.name.trim() || 'it up'}`, blocks: write(d, store.output(r)), at: Date.now() + 3200 }; show(true); } });
    const show = (fresh) => {
      const mine = trial?.type === t.id, left = mine ? trial.at - Date.now() : 0; go.disabled = Boolean(trial && trial.at > Date.now()); if (go.disabled) ctx.later(() => show(true), trial.at - Date.now() + 20); if (!mine) { out.replaceChildren(); return ctx.seat(null); }
      if (left > 0) { out.replaceChildren(h('div.trial-now', spot, voice(`${trial.says}.`))); ctx.seat(spot, 'think'); return; }
      const text = prose(trial.blocks); if (fresh) [...text.children].forEach((e, i) => { e.classList.add('enter'); e.style.setProperty('--dy', '8px'); e.style.animationDelay = `${i * 70}ms`; });
      out.replaceChildren(h('div.trial-now', h('p.meta', `${trial.title}, as ${d.name.trim() || 'a new type'}. The recording did not change.`), spot), text); if (!fresh) return ctx.seat(null); ctx.seat(spot, 'done'); ctx.later(() => ctx.seat(null), 4600);
    };
    show(false); return h('section.trial', h('h2', 'Try it'), h('p.meta', 'I use the words above, saved or not.'), h('div.trial-row', select({ label: 'Recording', hideLabel: true, value: rec, options: done.map((r) => [r.id, `${r.title}, ${when(r.recordedAt, 'day')}`]), onChange: (v) => { rec = v; } }), go), out);
  }
}

/** The prototype has no model. This turns a finished text into something that fits what you asked for. */
function write({ prompt }, blocks) {
  const plain = (r) => [r].flat().map((x) => x.b ?? x).join(''), rows = (b) => b.table.rows.map(([what, who, by]) => [{ b: who }, `: ${what[0].toLowerCase()}${what.slice(1)}, ${by.toLowerCase().replace(/^(mon|tues|wednes|thurs|fri|satur|sun)/, (d) => d[0].toUpperCase() + d.slice(1))}.`]);
  if (/action items/i.test(prompt)) return blocks;
  if (/question/i.test(prompt)) { const Q = { Summary: 'What was it about?', Decisions: 'What did you decide?', 'Action items': 'Who does what now?', 'Still open': 'What is still open?' }; return blocks.map((b) => b.h ? { h: Q[b.h] ?? b.h } : b.table ? { ul: rows(b) } : b); }
  if (/thought|order/i.test(prompt)) return [{ h: 'What is clear' }, ...blocks.filter((b) => b.ul), { h: 'What still turns around' }, { p: plain(blocks.findLast((b) => b.p)?.p ?? '') }];
  return blocks.filter((b) => !b.h).slice(0, 2);
}
