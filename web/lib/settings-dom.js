// Small DOM helpers of the Settings cards. Text from the owner or a model goes in with textContent only.
export const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
export const btn = (text, onclick, className = '') => h('button', { type: 'button', textContent: text, className, onclick });
export const field = (id, label, input) => h('p', {}, h('label', { htmlFor: id, textContent: label }), input);
export const recordings = (n) => `${n} ${n === 1 ? 'recording' : 'recordings'}`;
export const json = (method, path, body) => fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// ok: the connection is set. Not ok: not set, load error, or the Claude token expires soon.
export function mark(row, ok) {
  row.className = 'current ' + (ok ? 'tone-ok' : 'tone-attn');
  row.querySelector('.orb').hidden = false;
  row.querySelector('.glyph').className = 'glyph ' + (ok ? 'g-done' : 'g-blocked');
}
