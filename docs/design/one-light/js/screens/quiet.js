// The moment of joy, to look at on its own: the last recording that needed you is answered, and the list breathes out. Leaving puts everything back.
import home from './home.js';
let back = [];
export default { ...home, route: 'quiet', title: 'The last one answered', render(root, ctx, params) {
  const { store } = ctx, set = (id) => { if (store.get(id)) back.push(store.update(id, { state: 'Finalizing' })); }; ctx.onLeave(() => { if (!location.hash.startsWith('#/quiet')) for (const f of back.splice(0)) f(); });
  if (params.begun > 1) return home.render(root, ctx, params);
  if (!params.begun) { params.begun = 1; for (const r of store.needs().slice(0, -1)) set(r.id); params.id = 'done'; } // a text you have read already, so that nothing else asks for her
  home.render(root, ctx, params); if (root.querySelector('.skeleton')) return; // its module still loads: home draws again
  params.begun = 2; ctx.later(() => ctx.seat(ctx.list.stripPerch(), 'ask'), 700); ctx.later(() => { const end = store.needs().at(-1); if (end) set(end.id); }, 2200);
} };
