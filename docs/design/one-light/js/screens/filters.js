// Home with the filters open.
import home from './home.js';
import { openFilters } from '../filterpanel.js';
export default { ...home, route: 'filters', title: 'Filters', render(root, ctx, params) { home.render(root, ctx, params); if (params.begun || root.querySelector('.skeleton')) return; params.begun = 1; ctx.later(() => openFilters(ctx, ctx.list.el.querySelector('.more')), 60); } };
