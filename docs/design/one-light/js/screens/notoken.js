// No Claude token: only Settings can wake her.
import { standstill, gone, button } from '../trouble.js';

export default {
  route: 'notoken', title: 'No Claude token', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id }) {
    const rec = ctx.store.get(id); if (!rec) return gone(root, ctx);
    const retry = button({ label: 'Try again', onClick: () => { if (ctx.store.settings.claude.state === 'ok') return; ctx.fairy.act('shake'); ctx.toast('There is still no Claude token.'); } });
    standstill(root, ctx, id, 'notoken', { mood: 'sleep', title: 'I need a Claude token', line: 'I lost my voice.', text: 'Without it I cannot correct or write. When you save one, I go on by myself.', actions: [button({ label: 'Open Settings', kind: 'primary', onClick: () => ctx.go('settings', { part: 'connections', fix: 'claude' }) }), retry], notes: ['Your recording is safe.'] });
  },
};
