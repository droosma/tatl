/** Runs fn while holding the web lock for this file. When another uploader holds it: returns null without running fn, or with wait waits for its turn. */
export async function withLock(localId, fn, { wait = false } = {}) {
  if (!globalThis.navigator?.locks) return fn();
  return navigator.locks.request(`tatl-upload:${localId}`, { ifAvailable: !wait }, (lock) => (lock || wait ? fn() : null));
}
