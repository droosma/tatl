// Small DOM helpers of the recording sections. Text from a model, a transcript or the owner goes in with textContent only.
import { contextLabel, splitSpeaker } from '/lib/questions.js';

/** Parses one static markup string (never recording data) into its first element. */
export const html = (markup) => {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild;
};
export const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });
export const button = (text, onclick, cls = '') => Object.assign(el('button', text, cls), { type: 'button', onclick });
export const glyph = (name) => Object.assign(el('span', '', 'glyph g-' + name), { ariaHidden: 'true' });
export const iconButton = (name, label, onclick, text = '') => {
  const b = button('', onclick);
  b.append(glyph(name), ...(text ? [text] : []));
  b.setAttribute('aria-label', label);
  return b;
};

export const ctxLine = (n, text, isRef) => {
  const p = document.createElement('p');
  p.className = isRef ? 'ctx-line ref' : 'ctx-line';
  p.appendChild(document.createElement('span')).textContent = contextLabel(n);
  const { speaker, text: rest } = splitSpeaker(text);
  if (speaker) {
    const b = p.appendChild(document.createElement('strong'));
    b.className = 'speaker';
    b.textContent = speaker;
  }
  p.appendChild(document.createTextNode(rest));
  return p;
};

/** A horizontal swipe on `list` calls go(+1) or go(-1). */
export const swipeable = (list, go, signal) => {
  let from;
  list.addEventListener('pointerdown', (e) => { from = e.target.closest('textarea, button, select') ? null : e; }, { signal });
  list.addEventListener('pointerup', (e) => {
    if (!from) return;
    const dx = e.clientX - from.clientX, dy = e.clientY - from.clientY;
    from = null;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
  }, { signal });
};
