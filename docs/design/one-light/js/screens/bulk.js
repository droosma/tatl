// Home with several selected.
import home from './home.js';
export default { ...home, route: 'bulk', title: 'Several selected', render(root, ctx, params) {
  const { store } = ctx; if (!store.selected.size && !params.begun) { params.begun = 1; for (const id of ['work', 'd2', 'done']) if (store.get(id)) store.selected.add(id); if (store.get('d2')) store.get('d2').unknown = 1; ctx.list.update(); }
  home.render(root, ctx, params); ctx.onLeave(() => { if (!location.hash.startsWith('#/bulk')) { store.selected.clear(); } });
} };
