// Small DOM helpers of the Settings cards. Text from the owner or a model goes in with textContent only.
export const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
export const btn = (text, onclick, className = '') => h('button', { type: 'button', textContent: text, className, onclick });
export const field = (id, label, input, help) => {
  const box = h('p', {}, h('label', { htmlFor: id, textContent: label }), input);
  if (help) {
    box.append(h('span', { className: 'set-help', id: `${id}-help`, textContent: help }));
    input.setAttribute('aria-describedby', `${id}-help`);
  }
  return box;
};
export const recordings = (n) => `${n} ${n === 1 ? 'recording' : 'recordings'}`;
export const json = (method, path, body, signal) => fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
