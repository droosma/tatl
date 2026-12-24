// Home with the profile menu open.
import home from './home.js';
export default { ...home, route: 'menu', title: 'Your menu', render(root, ctx, params) {
  const { store } = ctx; if (!store.requests.length && !params.begun) { store.requests.push({ id: '4', login: 'joost', name: 'Joost', askedAt: '2026-12-23T08:00:00.000Z' }); store.users = store.users.filter((u) => u.id !== '4'); store.emit(); } // somebody asks again when you open this screen again
  home.render(root, ctx, params); if (!params.begun && !root.querySelector('.skeleton')) { params.begun = 1; ctx.later(() => ctx.openProfile(), 60); }
} };
