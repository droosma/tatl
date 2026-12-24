// No access: ask for a place on the list, then wait. Night in both themes, like sign in.
import { h, svg, fill, button, perch } from '../kit.js';
import { night } from './signin.js';

const GUEST = { id: '5', login: 'sanne', name: 'Sanne' }; // who looks at this page in the prototype
let leftAt = -1e9;

export default {
  route: 'noaccess', title: 'No access', area: 'Account', layout: 'bare',
  render(root, ctx, { fail }) {
    const { store } = ctx, me = store.users.find((u) => u.me && u.status === 'removed') ?? GUEST, person = () => store.users.find((u) => u.login === me.login), state = () => person()?.status === 'removed' ? 'blocked' : person() ? 'in' : store.requests.some((r) => r.login === me.login) ? 'asked' : 'none';
    const again = performance.now() - leftAt < 60, size = 60, seat = perch(size), title = h('h1'), text = h('div.gate-lines', { 'aria-live': 'polite' }), acts = h('div.gate-go'), n = night(root, ctx, { size, mood: state() === 'none' ? 'ask' : 'sleep' }); let her = null, failed = false;
    root.append(h('div.gate.alone', h('p.gate-brand', 'Tatl'), h('div.gate-text', title, text), acts)); ctx.onLeave(() => { leftAt = performance.now(); });
    const out = () => button({ label: 'Sign out', kind: 'text', large: true, onClick: () => ctx.go('signin') }), who = () => h('p', 'You are signed in as ', h('strong', me.name), '. Only people on the list can use this Tatl.');
    const paint = (say) => {
      const s = state(); title.textContent = s === 'asked' ? 'I asked' : s === 'in' ? 'You are on the list' : 'You are not on the list yet';
      fill(text, s === 'asked' ? h('p', 'You can come in as soon as you are added.') : s === 'in' ? h('p', 'Somebody added you.') : who(), say && h('p.gate-say', { 'data-mood': say.mood }, say.text));
      fill(acts, seat, s === 'none' ? button({ label: 'Ask for access', kind: 'primary', large: true, cls: 'gate-btn', onClick: ask }) : s === 'asked' ? button({ label: 'Try again', large: true, cls: 'gate-btn', onClick: retry }) : s === 'in' ? button({ label: 'Come in', kind: 'primary', large: true, cls: 'gate-btn', onClick: () => ctx.go('home') }) : null, out());
      const m = { none: 'ask', asked: 'sleep', in: 'done', blocked: 'rest' }[s]; n.seat(seat, m); return m;
    };
    const sit = (m) => { her?.setMood(m); her?.moveTo(seat.querySelector('.edge')); };
    const first = paint(); n.her.then((f) => { her = f; if (f) sit(first); });

    function ask() {
      if (fail && !failed) { failed = true; paint({ mood: 'trouble', text: 'I could not ask. Try again.' }); acts.querySelector('.gate-btn').focus(); return her?.act('shake'); } // #/noaccess?fail=1 shows this
      store.requests.push({ ...GUEST, askedAt: new Date().toISOString() }); store.emit(); paint(); title.tabIndex = -1; title.focus({ preventScroll: true }); ctx.announce('I asked. You can come in as soon as you are added.');
      if (!her || ctx.still()) return sit('sleep'); carry();
    }
    function retry() { const s = state(); if (s === 'in') return ctx.go('home'); const m = paint(s === 'asked' ? { mood: 'sleep', text: 'Not yet. Nobody has answered.' } : null); acts.querySelector('.btn').focus(); if (s === 'asked') her?.act('nestle'); else sit(m); }

    /** She takes the note over the top edge of the page and comes back in moonlight, to wait. */
    function carry() {
      const { app } = ctx, note = svg('svg', { viewBox: '0 0 34 24', width: 34, height: 24, class: 'sent-note', 'aria-hidden': 'true' }, svg('rect', { x: 1, y: 1, width: 32, height: 22, rx: 3.5, class: 'note-paper' }), svg('path', { d: 'M2.5 3.5 L17 14 L31.5 3.5', class: 'note-fold' }), svg('circle', { cx: 17, cy: 14.5, r: 3.4, class: 'note-seal' })); app.append(note);
      let on = true, px = null, tilt = 0; const stop = () => { on = false; note.remove(); app.removeAttribute('data-gone'); };
      const follow = () => { if (!on) return; const p = her.state(), dx = px === null ? 0 : p.x - px; px = p.x; tilt += (Math.max(-26, Math.min(26, dx * 3.4)) - tilt) * 0.12; note.style.transform = `translate(${p.x - 17}px, ${p.y + size * 0.22}px) rotate(${tilt}deg)`; requestAnimationFrame(follow); };
      ctx.onLeave(stop); follow(); her.moveTo({ x: app.clientWidth * 0.68, y: 0 }, { perch: false });
      ctx.later(() => app.toggleAttribute('data-gone', true), 900); // over the edge
      ctx.later(() => { her.setMood('sleep'); }, 1500);
      ctx.later(() => { stop(); sit('sleep'); }, 2100);
    }
    if (again) her?.moveTo(seat.querySelector('.edge'));
  },
};
