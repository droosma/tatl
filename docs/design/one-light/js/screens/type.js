// Choose a type: what should she write?
import { h, button, icon, perch, voice, actionBar } from '../kit.js';
import { run, follow, gone, head } from '../work.js';

export default {
  route: 'type', title: 'Choose a type', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id }) {
    const { store } = ctx, rec = store.get(id); if (!rec) return gone(root, ctx);
    let chosen = store.types.length === 1 ? store.types[0].id : null; const spot = perch(40), barPerch = perch(40), list = h('div.pick-types', { role: 'radiogroup', 'aria-label': 'What should I write?' });
    const start = button({ label: 'Start', cls: 'grow', disabled: true, onClick: () => { rec.typeId = chosen; ctx.fairy.act('nod'); run(store, rec.id, 'Writing'); } });
    const paint = () => {
      for (const b of list.children) { const on = b.dataset.id === chosen; b.setAttribute('aria-checked', String(on)); b.tabIndex = on || (!chosen && b === list.firstChild) ? 0 : -1; }
      start.disabled = !chosen; start.className = `btn grow ${chosen ? 'primary' : 'tonal'}`; start.querySelector('span').textContent = chosen ? `Start with ${store.types.find((t) => t.id === chosen).name}` : 'Start'; status.textContent = chosen ? '' : 'Choose one first.'; ctx.seat(chosen ? barPerch : spot, 'ask');
    };
    list.append(...store.types.map((t) => h('button.type-row', { role: 'radio', 'data-id': t.id, onclick: () => { chosen = t.id; paint(); } }, h('span.pick-tick', { 'aria-hidden': 'true' }, icon('check', 18)), h('span.main', h('span.title', t.name), t.prompt && h('span.text', t.prompt.split('\n')[0])))));
    list.addEventListener('keydown', (e) => { const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); const all = [...list.children], n = all[(all.indexOf(document.activeElement) + d + all.length) % all.length]; n.focus(); n.click(); });
    const status = h('span'); head(root, ctx, rec);
    root.append(h('div.w-type', { 'data-move': '' }, h('div.type-head', spot, h('div', voice('Hey, listen!'), h('h2', 'What should I write?'))), list, button({ label: 'Change the types', kind: 'text', onClick: () => ctx.go('types') })));
    ctx.bar(actionBar({ status, actions: [barPerch, start] })); paint(); follow(ctx, rec, 'type', root);
  },
};
