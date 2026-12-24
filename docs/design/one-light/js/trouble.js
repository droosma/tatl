// Failed, paused, no token: one block that says what is wrong, what is safe and what to do. The words are plain; only the state line is hers. Owner: area "work".
import { h, button, perch, voice, confirmIn } from './kit.js';
import { run, follow, gone, head } from './work.js';

/** title: the problem. text: the way out. settings: only Settings can solve it. far: how far she came. */
export const REASONS = {
  'speech-not-configured': { title: 'There is no Azure Speech connection', text: 'Add one in Settings, then try again.', settings: true },
  'speech-auth': { title: 'The Speech key was rejected', text: 'Check the key and the endpoint, then try again.', settings: true },
  'speech-unavailable': { title: 'Azure Speech does not answer', text: 'Try again later.' },
  'speech-truncated': { title: 'The transcript ends too early', text: 'Speech covers 62% of the recording. Accept it as it is, or transcribe again.', accept: true, far: 'Write it down' },
  'speech-empty': { title: 'I found no speech', text: 'Check the audio and the language, then try again.' },
  'ffmpeg-missing': { title: 'The server cannot find ffmpeg', text: 'Ask the server owner to install it.' },
  'ffmpeg-failed': { title: 'The audio could not be converted', text: 'The file may be damaged.' },
  'original-missing': { title: 'The uploaded file is missing', text: 'Upload the recording again.', lost: true },
  'audio-too-long': { title: 'The joined recording is too long', text: 'It is longer than 5 hours or larger than 500 MB. Upload fewer or shorter parts.' },
  'claude-not-configured': { claude: true, title: 'There is no Claude token', text: 'Add one in Settings, then try again.', settings: true, far: 'Write it down' },
  'claude-auth': { claude: true, title: 'The Claude token was rejected or has expired', text: 'Save a new token in Settings, then try again.', settings: true, far: 'Write it down' },
  'claude-missing': { title: 'The server cannot find the Claude Code CLI', text: 'Ask the server owner to install it.', far: 'Write it down' },
  'claude-unavailable': { title: 'Claude did not answer in time', text: 'Try again later.', far: 'Write it down' },
  'claude-failed': { title: 'Claude could not finish the step', text: 'Try again. The server log has details.', far: 'Correct' },
  internal: { title: 'An unexpected error stopped the work', text: 'Try again. The server log has details.' },
};

/** The page of a recording that stands still: block(slot) gives its words and buttons. */
export function standstill(root, ctx, id, name, { mood, title, line, text, notes = [], actions, below }) {
  const rec = ctx.store.get(id), spot = perch(56), acts = h('div.row', actions);
  head(root, ctx, rec); root.append(h('section.halt', { 'data-mood': mood, 'data-move': '', role: mood === 'trouble' ? 'alert' : null }, h('div.halt-seat', spot), h('div.halt-text', h('h2', title), line && voice(line), h('p', text), acts, notes.length ? h('ul.halt-notes', notes.map((n) => h('li', n))) : null)), below ?? '');
  ctx.seat(spot, mood, { size: 56 }); for (const b of acts.children) { b.addEventListener('pointerenter', () => ctx.fairy.lookAt(b)); b.addEventListener('pointerleave', () => ctx.fairy.lookAt(null)); } ctx.onLeave(() => ctx.fairy.lookAt(null));
  follow(ctx, rec, name, root); return { spot, acts };
}
export const again = (ctx, rec, state, ms) => { ctx.fairy.setMood(state === 'Writing' ? 'think' : 'listen'); run(ctx.store, rec.id, state, { ms }); };
export { gone, confirmIn, button, h };
