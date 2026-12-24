// Settings: one section at a time. This file holds the frame that Settings, What I write and Users share, and the sections Connections, How carefully I work, People and Tags.
import { h, fill, icon, marker, button, perch, field, tabs, toggle, chip, confirmIn, listRow, voice, notice } from '../kit.js';
import { when, now } from '../data.js';
import { run } from '../work.js';
import { REASONS } from '../trouble.js';

const n = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
export const recordings = (k) => n(k, 'recording');
const bad = (c) => c.state === 'missing' || c.state === 'rejected';

/* ================= the frame ================= */
export const SECTIONS = [
  { id: 'connections', label: 'Connections', icon: 'key', to: ['settings', { part: 'connections' }], value: ({ settings: { speech, claude } }) => { const b = [bad(speech) && 'Azure Speech', bad(claude) && 'Claude'].filter(Boolean); return b.length ? `${b.join(' and ')} ${b.length > 1 ? 'need' : 'needs'} you` : 'Both work'; }, alert: ({ settings: s }) => bad(s.speech) || bad(s.claude) },
  { id: 'care', label: 'How carefully I work', icon: 'settings', to: ['settings', { part: 'care' }], value: ({ settings: { steps } }) => `Write it up: ${(CARE.find(([m]) => m === steps.at(-1).model)?.[1] ?? steps.at(-1).model).toLowerCase()}` },
  { id: 'types', label: 'What I write', icon: 'page', to: ['types'], value: (s) => s.types.map((t) => t.name).join(', ') || 'No types yet' },
  { id: 'people', label: 'People', icon: 'people', to: ['settings', { part: 'people' }], value: (s) => n(s.people.length, 'name') },
  { id: 'tags', label: 'Tags', icon: 'tag', to: ['settings', { part: 'tags' }], value: (s) => n(s.tags.length, 'tag') },
  { id: 'users', label: 'Users', icon: 'person', to: ['users'], admin: true, value: (s) => `${n(s.users.filter((u) => u.status === 'active').length, 'person', 'people')}${s.requests.length ? `, ${s.requests.length} ${s.requests.length === 1 ? 'asks' : 'ask'} for access` : ''}`, alert: (s) => s.requests.length },
];
const mine = (store) => SECTIONS.filter((s) => !s.admin || store.me.role === 'Admin');

/** The section list at the left and the sheet at the right. On a phone only the section, with Back. Gives the element to fill. title: other than the name of the section. */
export function settingsFrame(root, ctx, id, { title, end } = {}) {
  const { store } = ctx, me = SECTIONS.find((s) => s.id === id), body = h('div.set-body', { 'data-move': '' }, h('div.set-head', h('h1', title ?? me.label), end));
  if (ctx.size() === 'phone') { root.append(h('div.set-one', body)); return body; }
  const nav = h('nav.set-nav', { 'aria-label': 'Settings' }, h('p.set-name', 'Settings')), paint = () => { nav.replaceChildren(nav.firstChild, ...mine(store).map((s) => h('button.set-link', { 'aria-current': s.id === id ? 'page' : null, onclick: () => ctx.go(...s.to) }, icon(s.icon), h('span', s.label), s.alert?.(store) ? h('span.set-dot', { 'data-mood': 'ask', 'aria-label': 'needs you' }, s.id === 'users' ? String(store.requests.length) : '!') : null))); };
  paint(); ctx.onChange(() => { const on = nav.contains(document.activeElement) && document.activeElement.querySelector('span')?.textContent; paint(); if (on) [...nav.querySelectorAll('button')].find((b) => b.querySelector('span').textContent === on)?.focus(); });
  root.append(h('div.set-frame', nav, h('div.set-sheet', body))); return body;
}
/** Draws a part again and keeps the keyboard where it was: controls with the same data-k are the same control. */
export function redraw(el, ...kids) { const k = el.contains(document.activeElement) ? document.activeElement.dataset.k : null; fill(el, kids); if (k) (el.querySelector(`[data-k="${k}"]:not(:disabled)`) ?? el.querySelector('button:not(:disabled), input'))?.focus({ preventScroll: true }); return el; }

export default {
  route: 'settings', title: 'Settings', area: 'Account', layout: 'page', group: 'settings',
  back: (ctx, p) => ctx.size() === 'phone' && p.part ? ['settings'] : ['home'],
  render(root, ctx, params) {
    if (!params.part && ctx.size() === 'phone' && !params.fix) return index(root, ctx);
    const part = PARTS[params.part] ? params.part : 'connections'; PARTS[part](settingsFrame(root, ctx, part), ctx, params);
  },
};
/** Phone: the sections with what they say now. */
function index(root, ctx) {
  const spot = perch(36), rows = mine(ctx.store); let first = null;
  root.append(h('h1', 'Settings'), h('div.set-index', rows.map((s) => { const a = s.alert?.(ctx.store) && !first; if (a) first = s; return listRow({ lead: h('span.set-icon', icon(s.icon)), title: s.label, text: s.value(ctx.store), end: [a && spot, icon('next')], onClick: () => ctx.go(...s.to) }); })));
  ctx.seat(first ? spot : null, first ? 'ask' : 'rest', { size: first ? 36 : 40 });
}

/* ================= connections ================= */
/** Failed and No token send you here without saying why. This looks at the page you came from: it gives 'speech', 'claude' or null, once. */
let came = null; addEventListener('hashchange', (e) => { const m = e.oldURL.match(/#\/(failed|notoken)(?:\?(.*))?$/), q = new URLSearchParams(m?.[2]); came = m ? { notoken: m[1] === 'notoken', reason: q.get('reason'), id: q.get('id') ?? 'fail' } : null; });
function broken(store) { const c = came; came = null; if (!c) return null; if (c.notoken) return 'claude'; const why = c.reason ?? store.get(c.id)?.reason ?? ''; return REASONS[why]?.settings ? why.split('-')[0] : null; }
const CONN = {
  speech: { name: 'Azure Speech', says: 'My ears.', icon: 'bars', mood: 'listen', none: 'Not set. I cannot hear without it.', no: 'Azure does not accept this key.', line: (c) => [c.host, h('span.key-end', { 'aria-label': `the key ends in ${c.last4}` }, `•••• ${c.last4}`)], ask: 'Delete the Speech address and key?' },
  claude: { name: 'Claude', says: 'My voice.', icon: 'pen', mood: 'think', none: 'Not set. I cannot tattle without it.', no: 'Claude does not accept this token.', line: (c) => [h('span.key-end', { 'aria-label': `the token ends in ${c.last4}` }, `•••• ${c.last4}`), `Expires about ${when(c.expires, 'long')}`], ask: 'Delete the Claude token?' },
};
const low = (t) => t.replace(/^(Today|Yesterday)/, (x) => x.toLowerCase());

function connections(body, ctx, { fix }) {
  const { store } = ctx, S = store.settings, live = {}, phone = ctx.narrow();
  fix ??= broken(store); // also as an address: #/settings?part=connections&fix=speech (the key was rejected) or fix=claude (there is no token)
  if (fix && CONN[fix] && !S[fix].fixed) { S[fix].state = fix === 'speech' ? 'rejected' : 'missing'; if (fix === 'claude') Object.assign(store.get('quota') ?? {}, { state: 'BlockedAuth', reason: 'claude-auth' }); store.emit(); }

  for (const id of ['speech', 'claude']) {
    const c = S[id], d = CONN[id], spot = perch(40), el = h('section.conn', { 'aria-label': d.name }); let open = c.state === 'missing', refused = '', endpoint = `https://${c.host}/`;
    const seat = (m, o) => ctx.seat(spot, m, o), state = () => ({ ok: ['done', 'check', `Works. Tested ${low(when(c.tested))}.`], untested: ['rest', 'clock', 'Not tested yet.'], testing: [d.mood, d.icon, 'Testing. This takes a moment.'], rejected: ['trouble', 'mark', d.no], missing: ['ask', 'key', d.none] })[c.state];
    const paint = () => {
      const [mood, shape, text] = state(), soon = c.state !== 'missing' && c.expires && new Date(c.expires) - now() < 30 * 864e5;
      const acts = c.state !== 'missing' && h('div.row.conn-acts', button({ label: c.state === 'testing' ? 'Testing' : 'Test', disabled: c.state === 'testing', 'data-k': 'test', onClick: test }), button({ label: open ? 'Cancel' : 'Replace', kind: 'text', 'aria-expanded': String(open), 'data-k': 'replace', onClick: () => { open = !open; refused = ''; paint(); if (open) el.querySelector('form input').focus(); } }));
      const stuck = c.state === 'ok' && c.fixed && store.recordings.find((r) => r.state === 'Failed' && r.reason?.startsWith(id));
      redraw(el, h('div.conn-head', h('span.set-icon', icon(d.icon)), h('div.conn-name', h('h2', d.name), voice(d.says)), spot, !phone && acts),
      c.state !== 'missing' && h('p.conn-line.meta', d.line(c).map((x, i) => [i ? h('i.dot') : null, h('span', x)])),
      h('p.conn-state', { 'data-mood': mood, role: 'status' }, marker({ mood, shape }, 26), h('span', text)), phone && acts,
      stuck && notice({ mood: 'done', text: `${stuck.title} stopped here. It can go on now.`, actions: [button({ label: 'Go on', kind: 'text', onClick: () => { run(store, stuck.id, 'Converting'); ctx.open(stuck); } })] }),
      soon && notice({ mood: 'ask', text: 'The token expires soon. Run claude setup-token and save the new token.' }), open && form());
    };
    const form = () => {
      const key = field({ label: id === 'speech' ? 'Key' : 'Token', type: 'password', maxlength: id === 'speech' ? 128 : 512, help: id === 'speech' ? '16 to 128 characters, from the Azure portal.' : 'Run claude setup-token and paste what it gives you.', 'data-k': 'key' }), end = id === 'speech' && field({ label: 'Endpoint', type: 'url', value: endpoint, placeholder: 'https://name.cognitiveservices.azure.com/', onInput: (v) => { endpoint = v; }, 'data-k': 'endpoint' });
      const save = (e) => {
        e.preventDefault(); const v = key.control.value; let host = null; try { const u = new URL(endpoint); host = u.protocol === 'https:' && u.host; } catch { /* not an address */ }
        refused = id === 'speech' && !host ? 'The endpoint starts with https:// and is an Azure Speech address.' : /\s/.test(v) || v.length < (id === 'speech' ? 16 : 20) ? (id === 'speech' ? 'A key has 16 to 128 characters and no spaces.' : 'A token has at least 20 characters and no spaces.') : '';
        if (refused) { err.textContent = refused; err.hidden = false; key.control.setAttribute('aria-invalid', 'true'); return (host || id === 'claude' ? key : end).control.focus(); }
        Object.assign(c, { last4: v.slice(-4), state: 'untested', fixed: true, wrong: /wrong/i.test(v) }); if (id === 'speech') c.host = host; else c.expires = new Date(2027, 11, 23).toISOString(); open = false;
        const wait = id === 'claude' ? store.recordings.filter((r) => r.state === 'BlockedAuth') : []; for (const r of wait) run(store, r.id, 'Writing'); store.emit(); paint(); el.querySelector('[data-k="replace"]').focus();
        ctx.toast(wait.length ? `Saved. ${recordings(wait.length)} ${wait.length === 1 ? 'goes' : 'go'} on.` : 'Saved.'); test(); // a changed connection is tested at once
      };
      const err = h('p.set-error', { role: 'alert', hidden: !refused }, refused), had = c.state !== 'missing';
      return h('form.conn-form', { onsubmit: save, novalidate: true }, end, key, err, h('div.row', h('button.btn.primary', { type: 'submit', class: '' }, h('span', 'Save')), had && h('span.push'), had && button({ label: `Delete the ${id === 'speech' ? 'key' : 'token'}`, kind: 'text', cls: 'quiet-danger', onClick: (e) => confirmIn(e.currentTarget, { question: d.ask, onYes: () => { const old = { ...c }; Object.assign(c, { state: 'missing', last4: '' }); store.emit(); open = true; paint(); home(); ctx.toast('Deleted.', { undo: () => { Object.assign(c, old); store.emit(); ctx.refresh(); } }); } }) })));
    };
    function test() {
      if (c.state === 'testing') return; const was = c.state === 'rejected' && !c.fixed; c.state = 'testing'; paint(); seat(d.mood);
      let done = false; const finish = () => { if (done) return; done = true; c.state = c.wrong || was ? 'rejected' : 'ok'; c.tested = now().toISOString(); store.emit(); }; ctx.onLeave(finish);
      ctx.later(() => { finish(); paint(); if (c.state === 'ok') { seat('done'); ctx.later(home, 4600); } else seat('trouble'); }, 1900);
    }
    live[id] = { c, el, seat, paint }; paint(); body.append(el);
  }
  /** She sits at the one that needs something: a missing one asks, a rejected one is trouble. Else she is at home. */
  function home() { const x = Object.values(live).find((l) => l.c.state === 'missing') ?? Object.values(live).find((l) => l.c.state === 'rejected'); x ? x.seat(x.c.state === 'missing' ? 'ask' : 'trouble') : ctx.seat(null); }
  home();
}

/* ================= how carefully I work ================= */
const CARE = [['haiku', 'Quick'], ['sonnet', 'Careful'], ['opus', 'Thorough']];
function care(body, ctx) {
  const { store } = ctx; body.append(h('p.set-lead', 'Quick is done soonest. Thorough thinks longest. Choose it for each step.'));
  for (const s of store.settings.steps) {
    const row = h('section.care', { 'aria-label': s.name }), known = () => CARE.some(([m]) => m === s.model); let other = !known();
    const put = (patch, text) => { const old = { ...s }; Object.assign(s, patch); store.emit(); paint(); ctx.toast(text, { undo: () => { Object.assign(s, old); store.emit(); ctx.refresh(); } }); };
    const paint = () => {
      const pick = tabs({ label: `How carefully: ${s.name}`, kind: 'segment', value: other ? 'other' : s.model, items: [...CARE.map(([id, label]) => ({ id, label })), { id: 'other', label: 'Other' }], onChange: (id) => { if (id === 'other') { other = true; paint(); return row.querySelector('.care-other input')?.focus(); } other = false; if (id !== s.model) put({ model: id }, `${s.name} is now ${CARE.find(([m]) => m === id)[1].toLowerCase()}.`); else paint(); } });
      for (const b of pick.children) { b.dataset.k = b.dataset.id; b.disabled = !s.on; } const name = other && s.on && field({ label: 'Model', value: known() ? '' : s.model, placeholder: 'The name of a Claude model', maxlength: 64, onEnter: use, end: button({ label: 'Use it', onClick: () => use(name.control.value) }) });
      row.toggleAttribute('data-off', !s.on);
      redraw(row, h('div.care-name', h('h2', s.name), h('p.meta', s.purpose)), pick, s.canOff ? h('div.care-switch', toggle({ label: `${s.name} is on`, hideLabel: true, on: s.on, onChange: (on) => put({ on }, `${s.name} is ${on ? 'on' : 'off'}.`) })) : h('div.care-switch'), name && h('div.care-other', name));
      const sw = row.querySelector('[role=switch]'); if (sw) sw.dataset.k = 'switch';
    };
    const use = (v) => { v = v.trim(); if (v) put({ model: v }, `${s.name} now uses ${v}.`); }; paint(); body.append(row);
  }
  ctx.seat(null);
}

/* ================= people, tags ================= */
const KIND = { people: { one: 'person', key: 'people', find: 'Find a name', lead: 'Press a name to change or remove it. Press two to make them one, when I spelled a name twice.' }, tags: { one: 'tag', key: 'tags', find: 'Find a tag', lead: 'Press a tag to change or remove it. Press two to make them one.' } };
const labels = (kind) => (body, ctx) => {
  const { store } = ctx, K = KIND[kind]; let chosen = [], text = '', asking = false; const chips = h('div.label-chips'), none = h('p.meta', { role: 'status' }), find = field({ label: K.find, hideLabel: true, placeholder: K.find, icon: 'search', onInput: (v) => { text = v; paint(); } });
  const count = (v) => store[kind].find((x) => x.name === v)?.count ?? 0, key = (v) => v.trim().toLowerCase();
  /** from becomes to (null removes it), in every recording. */
  function change(from, to, said) {
    const many = count(from), was = JSON.parse(JSON.stringify(store[kind])), recs = store.recordings.filter((r) => r[K.key].includes(from)).map((r) => [r, [...r[K.key]]]), had = store[kind].find((x) => x.name === to);
    for (const [r, list] of recs) r[K.key] = [...new Set(list.map((v) => v === from ? to : v).filter(Boolean))];
    store[kind] = to === null ? store[kind].filter((x) => x.name !== from) : had && to !== from ? store[kind].filter((x) => x.name !== from).map((x) => x === had ? { ...x, count: Math.max(x.count, store.recordings.filter((r) => r[K.key].includes(to)).length) } : x) : store[kind].map((x) => x.name === from ? { ...x, name: to } : x);
    chosen = []; asking = false; store.emit(); paint(); find.control.focus({ preventScroll: true }); ctx.toast(`${said} ${recordings(many)}.`, { undo: () => { store[kind] = was; for (const [r, list] of recs) r[K.key] = list; store.emit(); ctx.refresh(); } });
  }
  const press = (v) => { chosen = chosen.includes(v) ? chosen.filter((x) => x !== v) : [...chosen, v].slice(-2); asking = false; paint(); };
  const question = (q, yes, onYes) => h('div.label-ask', { role: 'group', 'aria-label': q }, h('p', q), h('div.row', button({ label: 'No', 'data-k': 'no', onClick: () => { asking = false; paint(); } }), button({ label: yes, kind: 'danger', onClick: onYes })));
  function panel() {
    const [a, b] = chosen; if (!a) return null;
    if (b) return h('div.label-panel', h('p', h('strong', b), ' becomes ', h('strong', a), ` in ${recordings(count(b))}.`), h('div.row', button({ label: `Make them one ${K.one}`, kind: 'primary', onClick: () => change(b, a, 'Merged in') }), button({ label: 'Swap', kind: 'text', 'data-k': 'swap', onClick: () => { chosen = [b, a]; paint(); } })));
    if (asking) return h('div.label-panel', question(`Remove ${a} from ${recordings(count(a))}?`, 'Remove', () => change(a, null, 'Removed from')));
    const go = button({ label: 'Rename', kind: 'primary', disabled: true, onClick: () => save() }), note = h('p.meta', { role: 'status' }), box = field({ label: `New name for ${a}`, value: a, maxlength: 64, onEnter: () => save(), onInput: () => sync() });
    const twin = () => store[kind].find((x) => key(x.name) === key(box.control.value) && x.name !== a), sync = () => { const v = box.control.value.trim(); go.querySelector('span').textContent = twin() ? 'Make them one' : 'Rename'; go.disabled = !v || v === a; note.textContent = twin() ? `${twin().name} exists. The two become one.` : ''; }, save = () => { if (go.disabled) return; const t = twin(); change(a, t?.name ?? box.control.value.trim(), t ? 'Merged in' : 'Renamed in'); };
    return h('form.label-panel', { onsubmit: (e) => e.preventDefault(), onkeydown: (e) => { if (e.key === 'Escape') { chosen = []; paint(); } } }, box, note, h('div.row', go, h('span.push'), button({ label: `Remove ${a}`, kind: 'text', cls: 'quiet-danger', 'data-k': 'remove', onClick: () => { asking = true; paint(); chips.querySelector('[data-k="no"]').focus(); } })));
  }
  function paint() {
    const shown = store[kind].filter((x) => !text.trim() || key(x.name).includes(key(text)) || chosen.includes(x.name));
    redraw(chips, shown.map((x) => { const c = chip({ label: x.name, count: x.count, selected: chosen.includes(x.name), onClick: () => press(x.name) }); c.dataset.k = `chip ${x.name}`; c.setAttribute('aria-label', `${x.name}, ${recordings(x.count)}`); return c; }));
    none.textContent = shown.length ? '' : `Nothing with “${text.trim()}”.`; const p = panel(); if (!p) return;
    const last = [...chips.children].find((c) => c.dataset.k === `chip ${chosen.at(-1)}`), row = [...chips.children].filter((c) => c.offsetTop === last.offsetTop).at(-1); row.after(p); // right under the row of what you pressed
    p.style.setProperty('--tip', `${last.offsetLeft + last.offsetWidth / 2 - p.offsetLeft}px`);
  }
  body.append(h('p.set-lead', K.lead), find, chips, none); paint(); ctx.seat(null);
  let width = 0; const eye = new ResizeObserver(() => { if (width && width !== chips.clientWidth && chosen.length && !asking) paint(); width = chips.clientWidth; }); eye.observe(chips); ctx.onLeave(() => eye.disconnect());
};
const PARTS = { connections, care, people: labels('people'), tags: labels('tags') };
