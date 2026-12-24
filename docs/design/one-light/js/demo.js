// The demo bar: outside the product. Picks a screen, a frame, a theme, and plays the story.
import { h, fill } from './kit.js';
import { STORY } from './story.js';

const LABEL = { frame: 'Size', theme: 'Theme' };
export function createDemo({ el, SCREENS, go, setDemo, store, get }) {
  const areas = [...new Set(SCREENS.map((s) => s.area))];
  const pick = h('select', { 'aria-label': 'Screen', onchange: () => { stop(); go(pick.value, {}, { fresh: true }); } }, areas.map((a) => { const g = h('optgroup', SCREENS.filter((s) => s.area === a).map((s) => h('option', { value: s.name }, s.label))); g.label = a; return g; }));
  const set = (key, cls, options) => h('div.set', { class: cls, role: 'group', 'aria-label': LABEL[key] }, h('span.set-label', LABEL[key]), options.map(([v, l]) => h('button', { 'data-key': key, 'data-v': v, onclick: () => setDemo({ [key]: v }) }, l)));
  const play = h('button.play', { onclick: () => timer ? stop() : start() }, 'Play the story'), still = h('button', { onclick: () => setDemo({ still: get().still ? null : '1' }) }, 'Still version');
  fill(el, h('b', 'Tatl prototype'), pick, play, h('a.lab', { href: 'fairy-lab.html' }, 'Fairy lab'), h('span.space'), set('frame', 'frame', [['desk', 'Desktop'], ['phone', 'Phone 390']]), set('theme', 'theme', [['light', 'Light'], ['dark', 'Dark']]), still);
  let timer = 0, i = 0;
  function step() { const s = STORY[i++]; if (!s) return stop(); s.do?.(store); if (s.go) go(s.go, s.params ?? {}); timer = setTimeout(step, s.ms); }
  function start() { i = 0; play.textContent = 'Stop the story'; step(); }
  function stop() { clearTimeout(timer); timer = 0; play.textContent = 'Play the story'; }
  document.querySelector('.app').addEventListener('pointerdown', (e) => { if (timer && e.isTrusted) stop(); }, true);
  return { stop, update({ name, theme, frame, still: st }) {
    pick.value = name; const v = { theme: document.querySelector('.app').dataset.theme, frame: frame ?? 'desk' };
    for (const b of el.querySelectorAll('[data-key]')) b.setAttribute('aria-pressed', String(v[b.dataset.key] === b.dataset.v)); still.setAttribute('aria-pressed', String(Boolean(st)));
  } };
}
