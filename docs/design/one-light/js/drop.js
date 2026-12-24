// Files over the window: she flies to meet them, on every page. Owner: area "list".
import { h, voice, perch } from './kit.js';
import { ctx } from './app.js';

const SOUND = /\.(m4a|mp3|wav|aac|ogg|opus|webm)$/i;
export function watchDrops(app) {
  let veil = null, away = 0, was = null; const files = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files'), closed = () => ['signin', 'noaccess'].includes(app.dataset.screen);
  function show() {
    if (veil) return; const st = ctx.fairy.state(), a = app.getBoundingClientRect(), slot = perch(88); let near = 60; was = null;
    if (st) for (const e of app.querySelectorAll('[data-perch]')) { const b = e.getBoundingClientRect(), d = Math.hypot(b.left + b.width / 2 - a.left - st.x, b.bottom - a.top - st.y); if (e.getClientRects().length && d < near) { near = d; was = { e, mood: st.mood, size: st.size }; } } // where she sits now, to send her back
    veil = h('div.drop-veil', { 'data-mood': 'listen' }, h('div', slot, voice('Let go. I catch it.', true), h('p.meta', 'm4a, mp3, wav or aac'))); app.append(veil); ctx.fairy.setMood('listen'); ctx.fairy.moveTo(slot.firstChild, { size: 88 });
  }
  function hide(back) { if (!veil) return; veil.remove(); veil = null; if (back && was?.e.isConnected) { ctx.fairy.setMood(was.mood); ctx.fairy.moveTo(was.e, { size: was.size }); } else if (back) ctx.seat(null); }
  addEventListener('dragover', (e) => { if (!files(e) || closed()) return; e.preventDefault(); show(); clearTimeout(away); away = setTimeout(() => hide(true), 260); }); // dragover repeats: when it stops, the files are gone
  addEventListener('drop', (e) => {
    if (!files(e) || closed()) return; e.preventDefault(); clearTimeout(away); const all = [...e.dataTransfer.files], good = all.filter((f) => SOUND.test(f.name) || f.type.startsWith('audio/')), bad = all.filter((f) => !good.includes(f)); hide(!good.length);
    if (good.length) { ctx.store.dropped = good.map((f) => ({ name: f.name, size: f.size })); ctx.go('add'); } // the add screen may read store.dropped
    if (bad.length) ctx.toast(`Not added: ${bad.map((f) => f.name).join(', ')}. Only m4a, mp3, wav and aac.`);
  });
}
