// One voice sample at a time per view: the play buttons of the speakers and the corrections share it.
import { clipPlayer } from '/lib/clip-player.js';
import { button, glyph } from '/lib/recording/dom.js';

export function playback(ctx) {
  const audio = new Audio();
  const player = clipPlayer({ fetch: ctx.fetch, audio, sleep: ctx.wait });
  let playing = null; // the play button that waits or plays
  const rest = (b) => {
    const sounded = b.dataset.on;
    delete b.dataset.on;
    b.removeAttribute('aria-busy');
    b.closest('.wline')?.classList.remove('playing');
    b.className = b.dataset.voice ? 'play voice' : 'play';
    b.replaceChildren(glyph('play'));
    b.setAttribute('aria-label', b.dataset.voice ? 'Play voice of ' + b.dataset.voice : 'Play line ' + b.dataset.line);
    if (sounded) b.stopped?.();
  };
  audio.addEventListener('ended', () => playing && rest(playing), { signal: ctx.signal });
  const stop = () => { player.stop(); if (playing) { rest(playing); playing = null; } };
  // The buttons were replaced: stop the sound and forget the button.
  const reset = () => { playing = null; player.stop(); };
  ctx.signal.addEventListener('abort', () => { player.stop(); audio.removeAttribute('src'); audio.load(); }, { once: true });
  const playButton = (line, scope, status, voice = '', purpose = 'speakers', onPlaying = () => {}, onStopped = () => {}) => {
    const b = button('', async () => {
      if (playing === b) { player.stop(); rest(b); playing = null; return; }
      if (playing) rest(playing);
      playing = b;
      b.setAttribute('aria-busy', 'true');
      b.setAttribute('aria-label', 'Loading line ' + line);
      status.textContent = '';
      const result = await player.play({ recordingId: ctx.id(), purpose, line });
      if (result === 'stopped') return;
      if (result === 'playing') { b.removeAttribute('aria-busy'); b.replaceChildren(glyph('stop')); b.setAttribute('aria-label', 'Stop line ' + line); b.closest('.wline')?.classList.add('playing'); b.dataset.on = '1'; onPlaying(); return; }
      rest(b); playing = null;
      if (result === 'unavailable') scope.classList.add('no-clips'); else status.textContent = 'The clip did not play. Try again.';
    }, 'play');
    b.dataset.line = line;
    b.stopped = onStopped;
    if (voice) b.dataset.voice = voice;
    rest(b);
    return b;
  };
  // How far the sound is, 0 to 1. 0 while the length is not known.
  const progress = () => (audio.duration > 0 ? Math.min(1, audio.currentTime / audio.duration) : 0);
  return { playButton, stop, reset, progress };
}
