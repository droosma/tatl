// No recordings yet: one stage, one line, one button. In the pane on a desktop, in the list on a phone. Owner: area "list".
import { h, button, perch, voice } from './kit.js';

/** { el, perch }: put el in the page and give perch to ctx.seat(perch, 'rest', { size }). */
let last = null;
export function nothingYet(ctx, where) {
  if (where === 'phone' && last?.isConnected && last.dataset.where === where) return { el: last, perch: last.querySelector('.perch') }; // the list draws often, she keeps her seat
  const px = where === 'phone' ? 104 : 120, slot = perch(px), add = where !== 'phone' && button({ label: 'Add recordings', icon: 'plus', kind: 'primary', large: true, onClick: () => ctx.go('add') });
  if (add) { add.addEventListener('pointerenter', () => ctx.fairy.lookAt(add)); add.addEventListener('pointerleave', () => ctx.fairy.lookAt(null)); }
  last = h('div.nothing-yet', { 'data-mood': 'rest', 'data-where': where }, h('div.stage', slot), voice('Nothing to tattle yet.', true), h('p', 'Bring me a recording. I listen, then I tell you who said what.'), add, h('p.meta', where === 'phone' ? 'm4a, mp3, wav or aac' : 'or drop audio files anywhere: m4a, mp3, wav, aac')); last.px = px; return { el: last, perch: slot };
}
