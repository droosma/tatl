// The profile menu. Who asks for access is answered here, in the row itself. Owner: area "list".
import { h, icon, iconButton, button, avatar } from './kit.js';

export function openProfile(ctx, anchor) {
  const { store, go } = ctx, item = (label, i, to) => h('button.menu-item', { onclick: () => { close(); go(to); } }, icon(i), h('span', label));
  const list = h('div.asks'), head = h('h3', 'Asks for access'), section = h('section.asks-part', { hidden: !store.requests.length }, head, list);
  /** The row becomes the answer and stays until the menu closes. The focus goes to Undo, not to the next person. */
  function settle(r, yes, row) {
    const at = store.requests.indexOf(r); if (at < 0) return; store.requests.splice(at, 1); const known = store.users.find((u) => u.id === r.id); if (yes && !known) store.users.push({ id: r.id, login: r.login, name: r.name, role: 'User', status: 'active' }); store.emit();
    const text = yes ? `${r.name} can use Tatl now.` : `${r.name} is not added.`, undo = button({ label: 'Undo', kind: 'text', onClick: () => { store.requests.splice(at, 0, r); if (yes && !known) store.users = store.users.filter((u) => u.id !== r.id); store.emit(); const b = ask(r); line.replaceWith(b); head.hidden = false; b.querySelector('.btn').focus(); } });
    const line = h('div.ask-row.answered', { 'data-mood': yes ? 'done' : 'rest' }, h('span.sign', { 'aria-hidden': 'true' }, icon(yes ? 'check' : 'close')), h('span.main', text), undo); row.replaceWith(line); undo.focus(); ctx.announce(text);
  }
  function ask(r) { const row = h('div.ask-row', { 'data-mood': 'ask' }, avatar(r.name, 36), h('span.main', h('strong', r.name), r.login.toLowerCase() !== r.name.toLowerCase() && h('span.meta', r.login)), button({ label: 'Add', kind: 'mood', 'aria-label': `Add ${r.name}`, onClick: () => settle(r, true, row) }), iconButton({ icon: 'close', label: `Do not add ${r.name}`, onClick: () => settle(r, false, row) })); return row; }
  list.append(...store.requests.map(ask));
  const admin = store.me.role === 'Admin', close = ctx.layer(h('div.menu.profile-menu', { role: 'dialog', 'aria-label': 'Your menu' },
    h('p.menu-me', avatar(store.me.name, 36), h('strong', store.me.name), h('span.meta', store.me.role)), admin && section,
    admin && item('Users', 'people', 'users'), item('Settings', 'settings', 'settings'), item('Sign out', 'signout', 'signin')), { anchor });
}
