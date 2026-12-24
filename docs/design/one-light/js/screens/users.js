// Users, for an admin: who asks for access, who can come in, who is removed. A section of Settings with its own address.
import { h, button, iconButton, avatar, perch, field, heading, confirmIn } from '../kit.js';
import { when } from '../data.js';
import { settingsFrame } from './settings.js';

let fresh = null; // who has just come in: she greets them

export default {
  route: 'users', title: 'Users', area: 'Account', layout: 'page', group: 'settings', back: (ctx) => ctx.size() === 'phone' ? ['settings'] : ['home'],
  render(root, ctx) {
    const { store, toast } = ctx, by = (a, b) => a.name.localeCompare(b.name, 'en'), active = store.users.filter((u) => u.status === 'active').sort(by), removed = store.users.filter((u) => u.status === 'removed').sort(by), admins = active.filter((u) => u.role === 'Admin').length;
    const body = settingsFrame(root, ctx, 'users'); let asks = null, spotFresh = null;
    /** Does it, draws the page again and gives an Undo. focus: where the keyboard goes on. */
    const act = (change, said, focus, away) => {
      const old = structuredClone({ users: store.users, requests: store.requests, me: store.me }), undo = () => { fresh = null; store.users = old.users; store.requests = old.requests; Object.assign(store.me, old.me); store.emit(); away ? ctx.go('users') : ctx.refresh(); };
      change(); store.emit(); if (away) ctx.go(...away); else { ctx.refresh(); (ctx.app.querySelector(`[data-k="${focus}"]`) ?? ctx.app.querySelector('.user-add input'))?.focus({ preventScroll: true }); } toast(said, { undo });
    };
    const come = (r) => { store.users = store.users.filter((u) => u.id !== r.id); store.users.push({ id: r.id, login: r.login, name: r.name, role: 'User', status: 'active' }); fresh = r.id; };
    const main = (u, ...text) => h('span.main', h('strong', u.name), h('span.meta', text.filter(Boolean).join(', ')));

    if (store.requests.length) body.append(h('section.user-part', heading('Asks for access'), h('ul', store.requests.map((r) => {
      const spot = perch(40); asks ??= spot; const drop = () => { store.requests = store.requests.filter((x) => x.id !== r.id); };
      return h('li.user-row', avatar(r.name, 40), main(r, r.login !== r.name.toLowerCase() && r.login, `Asked ${when(r.askedAt).replace(/^(Today|Yesterday)/, (x) => x.toLowerCase())}`), spot, button({ label: 'Add', kind: 'primary', 'aria-label': `Add ${r.name}`, onClick: () => act(() => { drop(); come(r); }, `${r.name} can use Tatl now.`, `more ${r.id}`) }), iconButton({ icon: 'close', label: `Do not add ${r.name}`, onClick: () => act(drop, `${r.name} is not added.`) }));
    }))));

    const wrong = h('p.set-error', { role: 'alert' }), add = () => {
      const v = login.control.value.trim().replace(/^@/, ''), have = store.users.find((u) => u.login.toLowerCase() === v.toLowerCase()); if (!v) return login.control.focus();
      wrong.textContent = have?.status === 'active' ? `${have.name} is on the list already.` : !/^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i.test(v) ? 'GitHub has no account of a person with this name.' : ''; if (wrong.textContent) return login.control.focus();
      const asked = store.requests.find((r) => r.login.toLowerCase() === v.toLowerCase()), name = have?.name ?? asked?.name ?? v; act(() => { store.requests = store.requests.filter((r) => r !== asked); come({ id: have?.id ?? asked?.id ?? `u${Date.now()}`, login: asked?.login ?? v, name }); }, `${name} can use Tatl now.`);
    };
    const login = field({ label: 'Add a person', placeholder: 'GitHub user name', autocapitalize: 'none', spellcheck: 'false', onEnter: add, onInput: () => { wrong.textContent = ''; }, end: button({ label: 'Add', onClick: add }) }); body.append(h('section.user-part.user-add', login, wrong));

    body.append(h('section.user-part', heading('Can come in', String(active.length)), h('ul', active.map((u) => {
      const last = u.role === 'Admin' && admins === 1, spot = u.id === fresh && (spotFresh = perch(40)), admin = u.role === 'Admin';
      const role = () => act(() => { u.role = admin ? 'User' : 'Admin'; if (u.me) store.me.role = u.role; }, `${u.name} is ${admin ? 'a user' : 'an admin'} now.`, `more ${u.id}`, u.me && admin ? ['settings'] : null), out = () => act(() => { u.status = 'removed'; u.role = 'User'; }, `${u.name} is removed.`, `in ${u.id}`, u.me ? ['noaccess'] : null);
      const more = !last && iconButton({ icon: 'more', label: `Change ${u.name}`, 'data-k': `more ${u.id}`, onClick: () => ctx.menu(more, [{ label: admin ? 'Make user' : 'Make admin', icon: 'key', onClick: role }, { label: 'Remove', icon: 'signout', danger: true, onClick: out }]) });
      return h('li.user-row', avatar(u.name, 40), main(u, u.login !== u.name.toLowerCase() && u.login, u.role, u.me && 'you'), spot, last ? h('span.meta.user-last', 'The last admin stays.') : more);
    }))));

    if (removed.length) body.append(h('section.user-part.gone', heading('Removed', String(removed.length)), h('ul', removed.map((u) => {
      const clear = button({ label: 'Clear data', kind: 'text', cls: 'quiet-danger', 'data-k': `clear ${u.id}`, onClick: () => { const row = clear.closest('li'), box = confirmIn(clear, { question: `Delete all recordings, settings and keys of ${u.name}? You cannot undo it.`, yes: 'Delete it all', onYes: () => { u.cleared = true; store.emit(); ctx.refresh(); toast(`The data of ${u.name} is gone.`); } }); row.classList.add('asking'); const eye = new MutationObserver(() => { if (!box.isConnected) { row.classList.remove('asking'); eye.disconnect(); } }); eye.observe(row, { childList: true, subtree: true }); } });
      return h('li.user-row', avatar(u.name, 40), main(u, u.login !== u.name.toLowerCase() && u.login, u.cleared ? 'No data left' : 'Their recordings are kept'), h('span.user-acts', button({ label: 'Let in again', kind: 'text', 'data-k': `in ${u.id}`, onClick: () => act(() => { u.status = 'active'; fresh = u.id; }, `${u.name} can use Tatl again.`, `more ${u.id}`) }), !u.cleared && clear));
    }))));

    const home = () => asks ? ctx.seat(asks, 'ask') : ctx.seat(null);
    if (spotFresh) { ctx.seat(spotFresh, 'done'); fresh = null; ctx.later(home, 4400); } else home();
  },
};
