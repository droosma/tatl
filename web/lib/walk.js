// Pure rules of the walk through the list. No DOM.
import { needsOrder, applyQuery, EMPTY_QUERY } from './list-filter.js';

/** The next recording that needs the owner, without the one just saved (its state in the list may be old). Or null. */
export const nextNeeding = (records, savedId) => records.find((r) => r.id === needsOrder(records.filter((x) => x.id !== savedId))[0]) ?? null;

/** Where Start goes: the first recording that needs the owner and is not open, else the open one if it needs the owner. Or null. */
export function startTarget(records, openId) {
  const ids = needsOrder(records);
  return ids.find((id) => id !== openId) ?? ids[0] ?? null;
}

/**
 * The id that the work area opens by itself after the first load of the list, or null.
 * `asked` (the id of `?open=`) wins while it is in the list. `closed`: the owner emptied the work area with Escape.
 */
export function firstToOpen(records, { asked = null, closed = false } = {}) {
  if (records.some((r) => r.id === asked)) return asked;
  if (closed) return null;
  return needsOrder(records)[0] ?? applyQuery(records, EMPTY_QUERY).find((r) => r.state === 'Done' && !r.processedAt)?.id ?? null;
}

/** The next finished, unprocessed recording of `shown` after `currentId`, then the ones before it. Or null. */
export function nextFinished(shown, currentId) {
  const open = (r) => r.state === 'Done' && !r.processedAt && r.id !== currentId;
  const at = shown.findIndex((r) => r.id === currentId);
  return shown.slice(at + 1).find(open) ?? shown.slice(0, Math.max(at, 0)).find(open) ?? null;
}

export const thanks = (next) => (next ? `Thank you. I write it up now. Next: ${next.title}.` : 'Thank you. I write it up now.');
export const ALL_TOLD = 'All told. Nothing left to read.';
export const LOSE_TEXT = 'You typed something that is not saved. Leave it?';
