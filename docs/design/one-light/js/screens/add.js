// Add recordings: the files that come in, who was there, and Start. She catches each file, then she waits at Start.
import { h, fill, button, iconButton, icon, svg, field, select, toggle, chip, perch, actionBar, voice } from '../kit.js';
import { now } from '../data.js';
import { run, frames, picker, topPeople, topTags, know } from '../work.js';

const ACCEPT = '.m4a,.mp3,.wav,.aac,audio/*', SOUND = /\.(m4a|mp3|wav|aac|ogg|opus|webm)$/i, WORDS = ['', '', 'both', 'all three', 'all four', 'all five', 'all six'];
const all = (n) => WORDS[n] ?? `all ${n}`, mb = (b) => b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`, local = (d) => new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
const SAMPLE = [['recording-1.m4a', 42e6], ['recording-2.m4a', 28e6]];
let shared = null, joined = null, ids = 0; // what you filled in stays when you look at another page

export default {
  route: 'add', title: 'Add recordings', area: 'At work', layout: 'page',
  render(root, ctx, { n, share, fail }) {
    const { store } = ctx, phone = ctx.size() === 'phone', barPerch = perch(40), refused = h('p.meta.add-refused', { role: 'status' }), pickFile = h('input.vh', { type: 'file', multiple: true, accept: ACCEPT, tabindex: '-1', 'aria-hidden': 'true', onchange: () => { const fs = [...pickFile.files], good = fs.filter((f) => SOUND.test(f.name) || f.type.startsWith('audio/')), bad = fs.filter((f) => !good.includes(f)); refused.textContent = bad.length ? `Not added: ${bad.map((f) => f.name).join(', ')}. Only m4a, mp3, wav and aac.` : ''; take(good); draw(); pickFile.value = ''; } });
    shared ??= { people: [], tags: [], typeId: store.types.find((t) => t.isDefault)?.id ?? null };
    const files = store.uploads, sheet = h('div.page-sheet'), page = phone ? root : sheet; let rows = new Map(), start; // on a desktop the page is a sheet, as in Settings, with its bar in it
    const take = (fs) => { for (const f of fs) files.push({ id: ++ids, name: f.name, size: f.size, title: f.name.replace(/\.\w+$/, '').replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase()), own: {}, t0: null, ms: 5200 + f.size / 14e3, fails: Boolean(fail) && files.length === 1 }); };
    if (store.dropped) { take(store.dropped); store.dropped = null; } else if (!files.length && n !== '0') take(SAMPLE.slice(0, share ? 1 : Number(n) || 2).map(([name, size]) => ({ name, size }))); // in the product the file picker opens before this page

    const part = (f) => f.t0 === null ? 0 : Math.min(f.fails ? 0.38 : 1, (performance.now() - f.t0) / f.ms), broken = (f) => f.fails && part(f) >= 0.38;
    const people = (f) => f.own.people ?? shared.people;

    /* ---------- one file ---------- */
    function ring() { const c = svg('circle', { cx: 22, cy: 22, r: 19, class: 'done', pathLength: 100, 'stroke-dasharray': '0 100' }), el = h('span.file-ring', { 'aria-hidden': 'true' }, svg('svg', { viewBox: '0 0 44 44', width: 44, height: 44 }, svg('circle', { cx: 22, cy: 22, r: 19, class: 'way' }), c), icon('bars')); el.set = (p) => c.setAttribute('stroke-dasharray', `${(p * 100).toFixed(1)} 100`); return el; }
    function row(f, i) {
      const r = ring(), spot = perch(40), state = h('span.file-state'), one = files.length === 1, more = h('div.file-more', { hidden: !f.open || Boolean(joined) || one });
      const again = button({ label: 'Try again', kind: 'text', onClick: () => { f.fails = false; f.t0 = performance.now() - f.ms * 0.38; tick(); ctx.seat(spot, 'listen', { act: 'nod' }); ctx.later(settle, 1400); } }); again.hidden = true;
      const bin = iconButton({ icon: 'trash', label: `Remove ${f.name}`, 'data-tip': 'Remove', cls: 'bin', onClick: () => { const at = files.indexOf(f); files.splice(at, 1); draw(); ctx.toast(`${f.title} is not added.`, { undo: () => { files.splice(at, 0, f); draw(); } }); (root.querySelectorAll('.file-row .bin')[Math.min(at, files.length - 1)] ?? root.querySelector('h1')).focus({ preventScroll: true }); } });
      const open = !joined && !one && h('button.icon-btn.file-open', { 'aria-label': `More for ${f.name}`, 'aria-expanded': String(Boolean(f.open)), onclick: () => { f.open = !f.open; open.setAttribute('aria-expanded', String(f.open)); more.hidden = !f.open; if (f.open && !more.firstChild) fill(more, extra(f)); } }, icon('down'));
      const title = h('input.file-title', { value: f.title, 'aria-label': `Title of ${f.name}`, oninput: () => { f.title = title.value; } });
      const el = h('li.file-row', { 'data-mood': 'listen' }, joined && h('div.file-moves', [['up', -1, 'Move up'], ['down', 1, 'Move down']].map(([ic, d, l]) => { const b = iconButton({ icon: ic, label: `${l}: ${f.name}`, 'data-tip': l, onClick: () => { files.splice(i, 1); files.splice(i + d, 0, f); draw(); root.querySelectorAll('.file-moves')[i + d]?.children[d < 0 ? 0 : 1].focus({ preventScroll: true }); } }); b.disabled = i + d < 0 || i + d >= files.length; return b; })),
        r, h('div.file-main', joined || one ? h('span.file-name', f.name) : title, h('span.meta', joined || one ? mb(f.size) : `${f.name}, ${mb(f.size)}`)), spot, state, again, h('div.file-ends', open, bin), more);
      if (f.open && !joined && !one) fill(more, extra(f)); let was = '';
      el.paint = () => { const p = part(f), bad = broken(f), t = bad ? 'Upload failed' : f.t0 === null ? 'Waiting' : p < 1 ? `Uploading ${Math.round(p * 100)}%` : 'Uploaded'; r.set(p); if (t !== was) { was = t; state.textContent = t; again.hidden = !bad; el.dataset.mood = bad ? 'trouble' : p >= 1 ? 'done' : 'listen'; if (bad || p >= 1) { const ic = icon(bad ? 'mark' : 'check'); r.lastChild.replaceWith(ic); } else if (el.dataset.ic !== 'bars') r.lastChild.replaceWith(icon('bars')); if (p >= 1) ctx.announce(`${f.title} is uploaded`); else if (bad) ctx.announce(`${f.title}: the upload failed`); } };
      el.spot = spot; el.paint(); rows.set(f, el); return el;
    }
    /* what is different for this one */
    const language = (o, cls) => { const s = select({ label: 'Language', value: o.language ?? 'Dutch', options: ['Dutch', 'English', 'German', 'French'], onChange: (v) => { o.language = v; } }); if (cls) s.classList.add(cls); return s; };
    const recorded = (o) => { const d = field({ label: 'Recorded', type: 'datetime-local', value: o.recordedAt ?? local(now()), onInput: (v) => { o.recordedAt = v; } }); return d; };
    const extra = (f) => [picker({ label: 'Who was there in this one', known: [...new Set([...shared.people, ...topPeople(store)])], value: [...people(f)], onChange: (v) => { f.own.people = [...v]; } }), picker({ label: 'Tags of this one', known: topTags(store, 4), value: [...(f.own.tags ?? shared.tags)], add: 'Add a tag', say: 'Tag', onChange: (v) => { f.own.tags = [...v]; } }),
      h('div.w-three', recorded(f.own), language(f.own), select({ label: 'Type', value: f.own.typeId ?? shared.typeId ?? '', options: [['', 'Choose later'], ...store.types.map((t) => [t.id, t.name])], onChange: (v) => { f.own.typeId = v; } }))];

    /* With one file left, the pickers on the page show and change what was set for that file. */
    const holds = (key) => files.length === 1 && files[0].own[key] !== undefined ? files[0].own : shared;
    const gate = () => { if (start) start.disabled = files.some(broken); }; // no Start while an upload has failed

    /* ---------- the page ---------- */
    function draw() {
      const count = files.length, one = count === 1, title = share && one ? 'Caught it' : joined && count > 1 ? `One recording, ${count} parts` : count > 1 ? `${count} recordings` : one ? 'Add a recording' : 'No recordings here'; rows = new Map(); if (count < 2) joined = null;
      const choose = (label, o = {}) => button({ label, icon: 'plus', onClick: () => pickFile.click(), ...o }), types = h('div.row', { role: 'group', 'aria-label': 'Type' }), paintTypes = () => fill(types, store.types.map((t) => { const c = chip({ label: t.name, selected: holds('typeId').typeId === t.id, onClick: () => { const o = holds('typeId'); o.typeId = o.typeId === t.id ? '' : t.id; paintTypes(); types.querySelector(`[data-id=${t.id}]`).focus({ preventScroll: true }); } }); c.dataset.id = t.id; return c; }), !holds('typeId').typeId && h('span.meta', 'You choose it later.')); paintTypes();
      const f = files[0], join = count > 1 && toggle({ label: 'Join into one recording', on: Boolean(joined), onChange: (on) => { joined = on ? { title: files[0].title } : null; draw(); root.querySelector('.add-join input').focus({ preventScroll: true }); } }); join && join.classList.add('add-join');
      const top = [pickFile, h('div.add-head', h('h1', title), count > 0 && choose('Add more', { kind: 'text' })), refused]; if (!phone) { fill(root, count ? sheet : null); fill(count ? sheet : root, top); } else fill(root, top);
      if (!count) { const spot = perch(88); root.append(h('div.add-none', spot, voice('Bring me a recording.', true), choose('Choose files', { kind: 'primary', large: true }), h('p.meta', 'or drop them anywhere: m4a, mp3, wav, aac'))); ctx.bar(null); return ctx.seat(spot, 'rest', { size: 88 }); }
      if (joined) page.append(h('div.add-joined', field({ label: 'Title of the whole', value: joined.title, onInput: (v) => { joined.title = v; } }), language(joined)));
      page.append(h('ul.add-files', { class: joined ? 'as-one' : '', 'aria-label': joined ? 'Parts, in order' : 'Files' }, files.map(row))); if (join) page.append(join);
      if (one) page.append(h('div.add-one', field({ label: share ? 'What was it?' : 'Title', value: f.title, onInput: (v) => { f.title = v; } })));
      page.append(h('section.add-for', { 'aria-label': joined || one ? 'About the recording' : `For ${all(count)}` }, !one && h('div.heading', h('h2', joined ? 'About the whole' : `For ${all(count)}`), h('span.meta', 'You can also do this later.')),
        picker({ label: 'Who was there?', known: topPeople(store), value: holds('people').people, onChange: () => know(store, 'people', holds('people').people) }), h('div.w-two', picker({ label: 'Tags', known: topTags(store, 4), value: holds('tags').tags, add: 'Add a tag', say: 'Tag', onChange: () => know(store, 'tags', holds('tags').tags) }), h('div.picker', h('h3', 'Type'), types)),
        one && h('div.w-two', recorded(f.own), language(f.own))));
      start = button({ label: one || joined ? 'Start' : `Start ${all(count)}`, kind: 'primary', cls: 'grow', onClick: go });
      const foot = actionBar({ status: 'SyncManager' in window ? phone ? '' : `${count > 1 ? 'They keep' : 'It keeps'} uploading while you do something else.` : 'Keep Tatl open until the upload is done.', actions: [barPerch, start] }); if (phone) ctx.bar(foot); else { foot.classList.add('sheet-bar'); sheet.append(foot); } gate(); tick(); catchAll();
    }
    let ticking = false; const tick = () => { if (ticking) return; ticking = true; let nextAt = 0; frames(ctx, (t) => { if (t > nextAt) { nextAt = t + 0.1; for (const e of rows.values()) e.paint(); gate(); } if (files.every((f) => f.t0 !== null && (part(f) >= 1 || broken(f)))) { for (const e of rows.values()) e.paint(); gate(); const b = files.find(broken); if (b) ctx.seat(rows.get(b).spot, 'trouble'); ticking = false; return false; } }); };
    /* she flies to each new file and it starts; then she waits at Start */
    const settle = () => ctx.seat(barPerch, 'ask'); let chain = 0;
    function catchAll() { const news = files.filter((f) => f.t0 === null); if (!news.length) return settle(); const me = ++chain; news.forEach((f, i) => { if (ctx.still()) { f.t0 = performance.now(); return; } ctx.later(() => { const r = rows.get(f); if (me !== chain || !r) return; ctx.seat(r.spot, 'listen', { act: 'nod' }); ctx.later(() => { f.t0 ??= performance.now(); }, i ? 640 : 380); }, 150 + i * 1050); }); ctx.later(() => me === chain && settle(), ctx.still() ? 0 : 500 + news.length * 1050); }

    function go() {
      const base = (f) => ({ people: [...people(f)], tags: [...(f.own.tags ?? shared.tags)], typeId: (f.own.typeId ?? shared.typeId) || null, language: f.own.language ?? 'Dutch', recordedAt: new Date(f.own.recordedAt || now()).toISOString(), state: 'Uploading' }), long = (b) => Math.max(1, Math.round(b / 9.3e5));
      const list = joined ? [{ ...base(files[0]), title: joined.title.trim() || files[0].name, language: joined.language ?? 'Dutch', people: [...shared.people], tags: [...shared.tags], typeId: shared.typeId, minutes: long(files.reduce((s, f) => s + f.size, 0)), size: files.reduce((s, f) => s + f.size, 0), parts: files.length, up: files.reduce((s, f) => s + part(f), 0) / files.length }]
        : files.map((f) => ({ ...base(f), title: f.title.trim() || f.name, fileName: f.name, size: f.size, minutes: long(f.size), up: part(f) }));
      const made = list.reverse().map(({ up, ...r }) => { const rec = store.add(r); run(store, rec.id, 'Uploading', { ms: 5000, from: Math.min(0.96, up) }); return rec; }).reverse(); // the first one stands on top
      files.length = 0; shared = joined = null; ctx.fairy.act('nod'); if (made.length > 1) ctx.toast(`${made.length} recordings started.`); ctx.go('progress', { id: made[0].id });
    }
    draw();
  },
};
