// Failed: the real problem, what is safe, and the way out. The filled button is the one that can solve it.
import { standstill, REASONS, again, gone, confirmIn, button } from '../trouble.js';
import { run } from '../work.js';
import { STEPS } from '../data.js';

export default {
  route: 'failed', title: 'Failed', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id, reason }) { // ?reason=speech-truncated shows another one
    const rec = ctx.store.get(id); if (!rec) return gone(root, ctx); const r = REASONS[reason ?? rec.reason] ?? { title: 'The work stopped', text: 'Try again.' }, retry = () => again(ctx, rec, r.far ? 'Correcting' : 'Converting');
    const twice = r.accept && button({ label: 'Transcribe again', onClick: () => confirmIn(twice, { question: 'This calls Azure again and costs money. Go on?', yes: 'Transcribe', no: 'Not now', onYes: () => again(ctx, rec, 'Converting') }) });
    const actions = r.accept ? [button({ label: 'Accept it as it is', kind: 'primary', onClick: () => run(ctx.store, id, 'Correcting') }), twice]
      : r.settings ? [button({ label: 'Open Settings', kind: 'primary', onClick: () => ctx.go('settings', { part: 'connections', fix: r.claude ? 'claude' : 'speech' }) }), button({ label: 'Try again', onClick: retry })]
      : r.lost ? [button({ label: 'Add recordings', kind: 'primary', onClick: () => ctx.go('add') })] : [button({ label: 'Try again', kind: 'primary', onClick: retry })];
    standstill(root, ctx, id, 'failed', { mood: 'trouble', title: r.title, text: r.text, actions, notes: [!r.lost && 'Your recording is safe.', r.far && `Done so far: ${STEPS.slice(0, STEPS.indexOf(r.far) + 1).join(', ')}.`].filter(Boolean) });
  },
};
