// Loading, and what goes wrong around it: the skeleton, a list that did not load, no connection, not saved, not found, and the toasts.
import { h, button, tabs, notice, skeleton, field, perch, icon } from '../kit.js';

const SHOW = [['wait', 'Loading'], ['list', 'Did not load'], ['offline', 'No connection'], ['save', 'Not saved'], ['gone', 'Not found'], ['toasts', 'Messages']];

export default {
  route: 'loading', title: 'Loading', area: 'Account', layout: 'split', group: 'loading',
  render(root, ctx, { show = 'wait' }) {
    const to = (s) => ctx.go('loading', { show: s }), load = () => { to('wait'); };
    ({ wait, list, offline, save, gone, toasts }[show] ?? wait)(root, ctx, { to, load });
    ctx.bar(h('div.moments', h('span.meta', 'Only in the prototype:'), h('div.moments-row', SHOW.map(([id, label]) => h('button.moment', { 'aria-pressed': String(id === show), onclick: () => to(id) }, label)))));
    ctx.later(() => ctx.app.querySelector('.moment[aria-pressed=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' }), 0);
  },
};

/** The final shape of a recording: title, date, tabs, text and side. Nothing in it moves. The app fades it in after 200 ms, so a fast answer never shows it. */
function wait(root, ctx) {
  const wide = ctx.size() === 'desk';
  root.append(h('div', { role: 'status', 'aria-busy': 'true' }, h('h1.vh', 'Loading'), h('div.sk-head', skeleton(0)), h('div.skeleton.sk-tabs', { 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), h('div.sk-cols', h('div', skeleton(4), skeleton(3)), wide && h('div.sk-side', skeleton(3)))));
  ctx.seat(null);
}
/** One thing that went wrong: what, what is safe, and the way on. */
function trouble(root, ctx, { mood = 'trouble', shape = 'mark', title, text, note, action }) {
  const spot = perch(40), box = notice({ mood, shape, title, text, note, actions: [action, spot], cls: 'hitch' }); root.append(h('h1.vh', title), box); ctx.seat(spot, mood);
}
function list(root, ctx, { to }) {
  const again = () => { to('wait'); setTimeout(() => { if (ctx.params.show === 'wait' && ctx.app.dataset.screen === 'loading') ctx.next(); }, 1300); };
  trouble(root, ctx, { title: 'The recordings did not load', text: 'I try again by myself in a moment.', note: 'Your recordings are safe.', action: button({ label: 'Try now', icon: 'retry', kind: 'primary', onClick: again }) });
  ctx.later(again, 9000);
}
const offline = (root, ctx, { to }) => trouble(root, ctx, { mood: 'sleep', shape: 'moon', title: 'No connection', text: 'You can still add recordings. They wait on this device and go up when you are back.', action: button({ label: 'Add recordings', icon: 'plus', kind: 'primary', onClick: () => ctx.go('add') }) });
const gone = (root, ctx) => trouble(root, ctx, { mood: 'rest', shape: 'question', title: 'This recording is not here', text: 'It was deleted, or the link is not complete.', action: button({ label: 'All recordings', kind: 'primary', onClick: () => ctx.go('home') }) });

/** Not saved: the message stands at the button that failed, and what you typed stays. */
function save(root, ctx) {
  const spot = perch(40), title = field({ label: 'Title', value: 'Weekly sync, with the new date' }), row = h('div.save-row', { 'data-mood': 'trouble' }), wrong = h('p.save-wrong', { role: 'alert' }, icon('mark'), 'Not saved. What you typed is still here.');
  const go = button({ label: 'Save again', kind: 'primary', onClick: () => { go.disabled = true; go.querySelector('span').textContent = 'Saving'; ctx.seat(spot, 'think'); ctx.later(() => { ctx.store.update('done', { title: title.control.value.trim() || 'Weekly sync' }); wrong.remove(); go.querySelector('span').textContent = 'Saved'; ctx.seat(spot, 'done'); ctx.later(() => ctx.go('details', { id: 'done' }), 1500); }, 900); } });
  row.append(go, spot, wrong); root.append(h('h1', 'Details'), h('div.save-form', title, row)); ctx.seat(spot, 'trouble');
}
/** The four kinds of a toast. One at a time, 4 s, with Undo 8 s. */
function toasts(root, ctx) {
  const say = (label, text, o) => h('li.list-row', h('span.main', h('span.title', label), h('span.text', text)), button({ label: 'Show', onClick: () => ctx.toast(text, o) }));
  root.append(h('h1', 'Messages'), h('p.set-lead', 'One line at the bottom. It never takes the focus and never covers a button.'), h('ul.toast-list',
    say('You did something', 'Weekly sync is processed.', { undo: () => ctx.toast('Weekly sync is open again.') }), say('You removed something', 'Voice note on the train is deleted.', { undo: () => ctx.toast('Voice note on the train is back.') }), say('Something is ready', 'The web page of Weekly sync is ready.'), say('It did not work', 'That did not work. Try again.', { mood: 'trouble' })));
  ctx.seat(null);
}
