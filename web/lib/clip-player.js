// One player per page: request a clip, wait until it exists, play it. fetch, audio and sleep are injected for tests.
export function clipPlayer({ fetch, audio, sleep, timeoutMs = 30000 }) {
  let turn = 0;
  const path = ({ recordingId, purpose, line }) => `/api/recordings/${encodeURIComponent(recordingId)}/clips/${purpose}/${line}`;

  async function request(clip) {
    const url = path(clip);
    try {
      const post = await fetch(`/api/recordings/${encodeURIComponent(clip.recordingId)}/clips`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ purpose: clip.purpose, line: clip.line }),
      });
      if (post.status === 200) return 'ready';
      if (post.status === 409) return 'unavailable';
      if (post.status !== 202) return 'failed';
      for (let waited = 0; waited < timeoutMs; waited += 500) {
        await sleep(500);
        const res = await fetch(url);
        if (res.status === 200) { res.body?.cancel?.(); return 'ready'; }
        if (res.status !== 202) return 'failed';
      }
    } catch { /* network error: failed */ }
    return 'failed';
  }

  const stop = () => { turn++; audio.pause(); };

  // -> 'playing' | 'unavailable' | 'failed' | 'stopped' (a newer press or stop() came first)
  async function play(clip) {
    stop();
    const mine = turn;
    const state = await request(clip);
    if (mine !== turn) return 'stopped';
    if (state !== 'ready') return state;
    audio.src = path(clip);
    try { await audio.play(); } catch { return 'failed'; }
    return mine === turn ? 'playing' : 'stopped';
  }

  return { request, play, stop };
}
