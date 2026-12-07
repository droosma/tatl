/** Returns a function that calls update at most once per minGapMs. A rejected update is ignored (offline). */
export function updateChecker({ update, now = Date.now, minGapMs = 60_000 }) {
  let last = -Infinity;
  return () => {
    const t = now();
    if (t - last < minGapMs) return;
    last = t;
    Promise.resolve().then(update).catch(() => {});
  };
}
