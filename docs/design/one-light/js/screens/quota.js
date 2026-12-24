// Paused on the usage limit: nothing to do. She sleeps, and wakes by herself.
import { standstill, again, gone, button, h } from '../trouble.js';
import { when, now } from '../data.js';

export default {
  route: 'quota', title: 'Paused', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id }) {
    const rec = ctx.store.get(id); if (!rec) return gone(root, ctx);
    const wake = button({ label: 'Try now', onClick: () => { wake.disabled = true; ctx.fairy.setMood('think'); ctx.announce('I try again.'); ctx.later(() => again(ctx, rec, 'Writing'), 900); } });
    standstill(root, ctx, id, 'quota', { mood: 'sleep', title: 'Paused', line: 'Out of breath. I try again in about an hour.', text: 'The Claude usage limit is reached. You do not have to do anything.', actions: [wake], notes: [`Next try at about ${when(new Date(now().getTime() + 36e5), 'time')}.`, h('span', 'The transcript is ready. ', h('button.w-link', { onclick: () => ctx.go('words', { id }) }, 'Read word for word'))] });
  },
};
