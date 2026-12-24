// Who is who: one row per voice. You name the voice she plays, and she takes you to the next one. On a phone: one voice at a time.
import { h, fill, button, iconButton, icon, clip, chip, heading, voice, perch, actionBar } from '../kit.js';
import { info } from '../data.js';
import { run, follow, gone, head, handOver, picker, topPeople, know, voicesOf, onCtrlEnter } from '../work.js';

const ELSE = 'Someone else';

export default {
  route: 'who', title: 'Who is who', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id, auto }) {
    const { store } = ctx, rec = store.get(id); if (!rec) return gone(root, ctx);
    const voices = voicesOf(store, rec, auto && rec.state === 'AwaitingSpeakers'), phone = ctx.size() === 'phone', asks = rec.state === 'AwaitingSpeakers', list = h('div.who-list'), dots = h('div.who-dots', { role: 'img' }), count = h('span.meta'), barPerch = perch(40);
    let at = Math.max(0, voices.findIndex((v) => !v.name)), rows = [], asking = null, open = null;

    /* what she thinks: a name of somebody who was there and has no voice yet */
    const guess = () => { const used = new Set(voices.map((v) => v.name).filter(Boolean)), out = {}; for (const v of voices) if (!v.name && (v.think || v.guess)) { const n = [v.guess, v.think, ...rec.people].find((p) => p && rec.people.includes(p) && !used.has(p)); if (n) { out[v.id] = n; used.add(n); } } return out; };
    const named = () => voices.filter((v) => v.name && v.name !== ELSE).length, left = () => voices.filter((v) => !v.name).length;

    const save = button({ label: 'Save names', onClick: () => { const g = guess(); if (!voices.some((v) => v.name)) for (const v of voices) if (g[v.id]) v.name = g[v.id]; finish(true); } });
    const skip = button({ label: phone ? 'No names' : 'Go on without names', kind: 'text', 'aria-label': 'Go on without names', onClick: () => finish(false) });
    const people = button({ label: 'Change the people', kind: 'text', onClick: changePeople }), back = button({ label: 'Back', onClick: () => go(at - 1) }), next = button({ label: 'Next voice', cls: 'grow', onClick: () => go(at + 1) });
    function finish(keep) {
      if (!asks) { if (!keep) return ctx.go('read', { id: rec.id }); store.update(rec.id, { voices, outdated: true }); ctx.toast('The names are saved.'); return ctx.go('read', { id: rec.id }); }
      ctx.fairy.act('nod'); const names = Object.fromEntries(voices.map((v) => [v.label, keep && v.name !== ELSE ? v.name : null])); if (rec.id !== 'who') rec.voices = null;
      rec.names = names; rec.typeId ? run(store, rec.id, 'Writing') : store.update(rec.id, { state: 'AwaitingType' });
    }

    /* one voice */
    function row(v, i, g) {
      const on = i === at, spot = perch(40), name = v.name ?? (g ? `I think ${g}` : 'Not named');
      const c = clip({ label: v.label, seconds: v.seconds, seed: v.seed, large: on, bars: on || phone ? 30 : 20, onPlay: () => { if (i !== at) return go(i, true); el.classList.add('playing'); ctx.seat(spot, 'listen'); }, onStop: () => { el.classList.remove('playing'); if (el.isConnected && at === i) ctx.seat(left() ? spot : barPerch, asks || left() ? 'ask' : 'rest'); }, onLevel: ctx.fairy.hear });
      const el = h('section.who-row', { class: `${on ? 'on' : ''} ${v.name ? 'named' : ''}`, 'data-mood': 'ask', 'aria-label': v.name ? `${v.label}, ${v.name}` : v.label, 'aria-current': on ? 'true' : null }, h('div.who-sound', c.play, c.wave, spot));
      if (!on) el.append(h('button.who-line', { onclick: () => go(i), 'aria-label': `${v.label}: ${name}. Open` }, h('span.who-quote', `“${v.quote}”`), h('span.who-name', { class: v.name ? 'yes' : '' }, v.name && icon('check', 18), name)));
      else {
        const names = [...rec.people, ELSE].map((n, k) => { const mine = v.name === n, sug = !v.name && g === n, b = chip({ label: [sug && h('small', 'I think '), n], selected: mine ? true : sug ? undefined : false, dashed: sug, onClick: () => pick(v, i, n, b) }); b.dataset.k = k + 1; if (sug) { b.dataset.sug = ''; b.setAttribute('aria-pressed', 'false'); } return b; });
        el.append(h('div.who-main', h('p.who-quote', `“${v.quote}”`), h('div.who-names', { role: 'group', 'aria-label': `Name of ${v.label}` }, names),
          h('div.who-foot', h('p.meta', asking === v.id ? 'I listen to this voice again.' : g && !v.name ? `${v.reason2 ?? v.reason ?? 'It is the only name that is left'}.` : v.name ? '' : 'I do not know this voice.'), button({ label: 'Other parts', kind: 'text', 'aria-expanded': String(open === v.id), onClick: () => { open = open === v.id ? null : v.id; paint(); } }), button({ label: 'Ask again', kind: 'text', disabled: Boolean(asking), onClick: () => ask(v) }), phone && people),
          open === v.id && parts(v)));
      }
      return Object.assign(el, { clip: c, spot });
    }
    /* other places where you hear this voice */
    function parts(v) {
      const n = voices.indexOf(v), lines = store.transcript.filter((l) => l.who === ['Mara', 'Bram', 'Noor'][n]), box = h('div.who-parts'); let k = 0;
      const draw = () => { const l = lines[k], c = clip({ label: `part ${k + 1}`, seconds: 3, seed: l.n + 20, wave: false, onPlay: () => ctx.seat(rows[at].spot, 'listen'), onStop: () => ctx.seat(rows[at].spot, 'ask'), onLevel: ctx.fairy.hear }), before = store.transcript[l.n - 2];
        const prev = iconButton({ icon: 'back', label: 'Part before', onClick: () => { k -= 1; draw(); } }), nxt = iconButton({ icon: 'next', label: 'Next part', onClick: () => { k += 1; draw(); } }); prev.disabled = k === 0; nxt.disabled = k === lines.length - 1;
        fill(box, c.play, h('div.lines', before && h('p.other', before.text), h('p', l.text)), h('div.pager', prev, h('span.meta', `${k + 1} of ${lines.length}`), nxt)); }; draw(); return box;
    }
    function ask(v) { asking = v.id; paint(); ctx.seat(rows[at].spot, 'think'); ctx.announce('I listen to this voice again.'); ctx.later(() => { asking = null; const used = Object.values(guess()).concat(voices.map((x) => x.name)); v.name = null; v.guess = guess()[v.id] ?? rec.people.find((p) => !used.includes(p)) ?? null; v.reason2 = v.guess ? 'The others call this voice by that name' : null; paint(); if (!v.guess) { ctx.fairy.act('shake'); } ctx.seat(rows[at].spot, 'ask', { act: v.guess ? 'nod' : 'shake' }); }, 2600); }

    function pick(v, i, n, b) {
      if (n !== ELSE) for (const x of voices) if (x !== v && x.name === n) x.name = null; // one name, one voice
      v.name = n; handOver(ctx, b); open = null; const to = [...voices.keys()].map((k) => (i + 1 + k) % voices.length).find((k) => !voices[k].name) ?? -1; ctx.announce(`${v.label} is ${n}.`);
      if (to < 0) { paint(); ctx.fairy.act('nod'); ctx.seat(barPerch, asks ? 'ask' : 'rest'); return save.focus({ preventScroll: true }); }
      ctx.later(() => go(to, true), phone ? 260 : 0); if (phone) paint();
    }
    function go(i, play) { if (i < 0 || i >= voices.length) return; const dir = Math.sign(i - at); rows[at]?.clip.stop(); at = i; open = null; paint(phone ? dir : 0); const r = rows[at]; ctx.seat(r.spot, 'ask'); (r.querySelector('[data-sug]') ?? r.querySelector('.who-names [aria-pressed=true]') ?? r.querySelector('.who-names button'))?.focus({ preventScroll: true }); if (!phone) r.scrollIntoView({ block: 'nearest' }); ctx.announce(`Voice ${i + 1} of ${voices.length}`); if (play) ctx.later(() => r.isConnected && r.clip.start(), 420); }

    function paint(dir = 0) {
      const g = guess(), n = named(), sug = Object.keys(g).length, any = voices.some((v) => v.name), done = !left(); rows.forEach((r) => r?.clip.stop());
      rows = voices.map((v, i) => phone && i !== at ? null : row(v, i, g[v.id])); fill(list, rows.filter(Boolean)); if (dir) { list.firstChild.classList.add('enter'); list.firstChild.style.setProperty('--dx', `${dir * 20}px`); }
      count.textContent = phone ? `${at + 1} of ${voices.length}` : done ? 'All named' : `${voices.length - left()} of ${voices.length} named`;
      fill(dots, voices.map((v, i) => h('i', { class: `${i === at ? 'now' : ''} ${v.name ? 'done' : ''}` }))); dots.setAttribute('aria-label', `Voice ${at + 1} of ${voices.length}`);
      save.querySelector('span').textContent = any ? (n ? `Save ${n} ${n === 1 ? 'name' : 'names'}` : 'Save') : sug ? sug === 1 ? 'Use the guess' : sug === 2 ? 'Use both guesses' : `Use ${sug} guesses` : 'Save names'; save.disabled = !any && !sug; save.className = `btn ${any ? 'primary' : 'tonal'}`;
      if (!phone) return; back.disabled = at === 0; const end = at === voices.length - 1 || done; ctx.bar(actionBar({ actions: end ? [back, skip, barPerch, save] : [back, skip, next] }));
    }
    function changePeople() {
      const now = [...rec.people], close = ctx.sheet({ title: 'Who was there?', content: h('div.stack', picker({ label: 'People', hideLabel: true, known: topPeople(store, 8), value: now }), h('p.meta', 'I offer these names for every voice.')), foot: button({ label: 'Use these people', kind: 'primary', onClick: () => { know(store, 'people', now); close(); store.update(rec.id, { people: now }); for (const v of voices) if (v.name && v.name !== ELSE && !now.includes(v.name)) v.name = null; paint(); ctx.seat(rows[at].spot, 'ask'); } }) });
    }

    head(root, ctx, rec, { end: asks && !phone && button({ label: 'Later', kind: 'text', onClick: () => ctx.narrow() ? ctx.go('home') : ctx.next(rec.id) }) });
    root.append(h('div.who-page', { 'data-move': '' }, heading('Who do you hear?', count), !phone && voice('Pick a name and I play you the next voice.'), phone && dots, list, ctx.size() === 'desk' && h('p.work-keys', h('kbd', 'Ctrl'), ' + ', h('kbd', 'Enter'), ' takes my guess and plays the next voice')));
    paint(); if (!phone) ctx.bar(actionBar({ status: h('span.who-change', h('span', 'The right name is not here? '), people), actions: [skip, barPerch, save] }));
    ctx.seat(left() ? (rows[at]).spot : barPerch, asks ? 'ask' : 'rest');
    onCtrlEnter(ctx, () => { const v = voices[at], n = v.name ?? guess()[v.id]; left() && n ? pick(v, at, n, rows[at].clip.play) : left() ? (ctx.fairy.act('shake'), rows[at].querySelector('.who-names button').focus({ preventScroll: true })) : save.click(); });
    if (phone) { let x0 = 0, y0 = 0; list.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true }); list.addEventListener('touchend', (e) => { const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0; if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) go(at + (dx < 0 ? 1 : -1)); }, { passive: true }); }
    if (auto) [1600, 3300, 5000].forEach((ms, k) => ctx.later(() => (rows[at] ?? rows[0]).querySelector(k === 2 ? '.who-names button:nth-child(3)' : '[data-sug]')?.click(), ms)); // the story presses for you
    follow(ctx, rec, 'who', root);
  },
};
