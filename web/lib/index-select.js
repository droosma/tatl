import { addLabels, removeLabel, addToAll, exact, ignoreCase, keepShown, joinSelected, joinRefusalText } from '/lib/bulk.js';
import { defer, flushPending } from '/lib/defer.js';
import { fillChoosePart, fillDeletePart, plural } from '/lib/bulk-panel.js';
import { loadSuggestions } from '/lib/chips.js';
import { removeForRecording } from '/lib/outbox.js';
import { isPlainClick, WIDE } from '/lib/work-pane.js';

export function mountSelection({ $, el, records, setRecords, api, patchInOrder, toast, endToast, draw, reload, paneId, closeWork, open }) {
  const find = (id) => records().find((r) => r.id === id);
  // The selected ids live outside the DOM, so a redraw keeps them. The list takes hidden rows out of the set with keep().
  let selected = new Set();
  let anchor = null; // the row of the last plain pick: Shift click selects from here

  function pick(id, range) {
    const ids = [...$('recordings').querySelectorAll('li[data-id]')].map((li) => li.dataset.id);
    if (range && anchor && ids.includes(anchor) && ids.includes(id)) {
      const [a, b] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y);
      for (const k of ids.slice(a, b + 1)) selected.add(k);
    } else {
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      anchor = id;
    }
    draw();
    $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"] .pick`)?.focus(); // a redraw must not drop the keyboard position
  }

  let shownNow = [];
  let mode = ''; // the part that is open: 'people', 'tag', 'delete' or ''
  let part = null;
  let partToken = 0;
  let partCount = 0;
  let held = () => {}; // draws a waiting change again on a list that was just loaded
  let keyboard = false; // the last press in the panel came from the keyboard
  const PARTS = { people: 'bulkPeople', tag: 'bulkTag', delete: 'bulkDelete' };
  function renderBar(shown = shownNow) {
    shownNow = shown;
    const n = selected.size;
    $('bulkBar').hidden = n === 0;
    $('bulkHead').hidden = n === 0;
    document.body.classList.toggle('selecting', n > 0);
    if (n === 0 && mode) openPart('');
    $('bulkCount').textContent = `${n} selected`;
    $('bulkAll').hidden = shown.every((r) => selected.has(r.id));
    $('bulkAll').textContent = `Select all ${shown.length}`;
    renderActions();
    if (mode === 'delete' && partCount !== n) openPart('delete'); // the question names the count
    else part?.update?.();
    sizePanel();
  }
  // An action that does not work for all of them shows for how many it does.
  function renderActions() {
    const n = selected.size;
    const open = shownNow.filter((r) => selected.has(r.id) && r.state === 'Done' && !r.processedAt).length;
    const counts = { bulkProcessed: open, bulkDownload: withOutput().length };
    for (const [id, k] of Object.entries(counts)) {
      const some = k > 0 && k < n;
      const badge = $(id).querySelector('.of');
      badge.hidden = !some;
      badge.textContent = some ? String(k) : '';
      if (some) $(id).setAttribute('aria-label', `${$(id).querySelector('.l').textContent}, ${k} of ${n}`);
      else $(id).removeAttribute('aria-label');
    }
    $('bulkDownload').disabled = counts.bulkDownload === 0;
    $('bulkDownload').title = counts.bulkDownload ? '' : 'None of these has a text yet';
    $('bulkProcessed').disabled = counts.bulkProcessed === 0;
    $('bulkProcessed').title = counts.bulkProcessed ? '' : 'None of these is finished and still to be processed';
  }
  // An open part takes room from the list: scroll so that the selected rows stay above it.
  // After the part grew by `grew` pixels, only the rows that were in sight above it count.
  function revealSelected(grew) {
    let rows = [...$('recordings').querySelectorAll('li.picked')];
    if (!rows.length) return;
    const wide = matchMedia(WIDE).matches; // a wide screen scrolls the list column, not the page
    const column = document.querySelector('.home-list');
    const top = (wide ? column.getBoundingClientRect().top : 0) + document.querySelector('.list-head').offsetHeight + ($('recordings').querySelector('.day-head')?.offsetHeight ?? 0);
    const panelTop = $('bulkBar').getBoundingClientRect().top;
    if (grew !== undefined) rows = rows.filter((row) => { const r = row.getBoundingClientRect(); return r.top >= top - 1 && r.bottom <= panelTop + grew + 1; });
    if (!rows.length) return;
    const first = rows[0].getBoundingClientRect();
    const hidden = rows.at(-1).getBoundingClientRect().bottom - panelTop;
    const by = first.top < top ? first.top - top : Math.max(0, Math.min(hidden, first.top - top));
    (wide ? column : window).scrollBy({ top: by, behavior: 'instant' });
  }
  // The toast sits above the panel.
  const sizePanel = () => document.documentElement.style.setProperty('--bulk-h', $('bulkBar').hidden ? '0px' : `${$('bulkBar').offsetHeight}px`);
  // The list does not carry an "has output" flag, so a Done row stands for one.
  const withOutput = () => shownNow.filter((r) => selected.has(r.id) && r.state === 'Done');
  const MAX_ZIP_IDS = 100;
  let barHeight = 0;
  // A part that grows moves the toast and the end of the page, and can cover a selected row: a late line, such as the preview.
  new ResizeObserver(() => {
    const grew = $('bulkBar').offsetHeight - barHeight;
    barHeight += grew;
    sizePanel();
    if (mode && grew > 0) revealSelected(grew);
  }).observe($('bulkBar'));
  function clearSelection() {
    selected = new Set();
    anchor = null;
    draw();
  }
  $('bulkDone').addEventListener('click', clearSelection);
  $('bulkAll').addEventListener('click', () => { selected = new Set(shownNow.map((r) => r.id)); draw(); $('bulkPeople').focus(); });
  $('bulkBar').addEventListener('click', (e) => { keyboard = e.detail === 0; }, true);
  for (const [name, id] of Object.entries(PARTS)) $(id).addEventListener('click', () => openPart(mode === name ? '' : name));

  async function openPart(next) {
    const token = ++partToken;
    const opened = mode !== next; // false when the delete question is made again for a new count
    mode = next;
    part = null;
    for (const [name, id] of Object.entries(PARTS)) $(id).setAttribute('aria-expanded', String(name === next));
    const host = $('bulkPart');
    if (!next) { host.hidden = true; sizePanel(); return; }
    if (next === 'delete') {
      partCount = selected.size;
      part = fillDeletePart(host, { count: () => selected.size, onYes: confirmDelete, onKeep: () => { openPart(''); $('bulkDelete').focus(); } });
    } else {
      const suggestions = await loadSuggestions(next === 'people' ? 'attendees' : 'tags');
      if (token !== partToken) return; // another press came while the names loaded
      part = fillChoosePart(host, { kind: next, count: () => selected.size, suggestions, onApply: (chosen) => applyLabels(next, chosen), present: () => presentLabels(next), onRemove: (value) => removeLabelFromSelected(next, value) });
      if (next === 'people') askPreview(token);
    }
    host.hidden = false;
    // The part stands before the bar, so the keyboard goes into it: Tab would not reach it from the button.
    if (next === 'delete') part.focus(); // the safe answer
    else if (keyboard) host.querySelector('button, input')?.focus();
    sizePanel();
    if (opened) revealSelected();
  }
  // The line shows when a finished recording of the selection has a label without a name. The server counts: the list carries no transcript.
  async function askPreview(token) {
    const ids = [...selected].filter((id) => shownNow.some((r) => r.id === id && r.state === 'Done'));
    if (!ids.length || ids.length > 100) return;
    const res = await fetch('/api/recordings/speakers-unknown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(() => null);
    if (res?.ok && token === partToken) part?.setAsk((await res.json()).count > 0);
  }
  $('bulkDownload').addEventListener('click', () => {
    const ids = withOutput().map((r) => r.id);
    if (ids.length > MAX_ZIP_IDS) { toast('Select at most 100.'); return; }
    const left = selected.size - ids.length;
    const a = document.createElement('a');
    a.href = ids.length === 1 ? `/api/recordings/${encodeURIComponent(ids[0])}/artifacts/output.md` : '/api/recordings/outputs.zip?' + ids.map((id) => 'id=' + encodeURIComponent(id)).join('&');
    a.click(); // a plain GET: the browser streams the file to disk. The selection stays.
    toast(`Downloading ${ids.length} text${ids.length === 1 ? '' : 's'}.` + (left ? ` ${left} ${left === 1 ? 'has' : 'have'} no text yet.` : ''));
  });

  // People, Tag and Delete wait for the toast and send after it: Undo has nothing to take back.
  // apply() changes the list on the screen and can run again on a new list. revert() undoes it. send() reports { failed: [ids] }.
  function change({ ids, text, apply, revert, send }) {
    const redo = () => { apply(); };
    let h;
    h = defer({
      apply: () => { held = redo; redo(); selected = new Set(); anchor = null; openPart(''); draw(); },
      revert: () => { revert(); selected = new Set(ids); draw(); },
      send: async (options) => {
        const { failed = [] } = (await send(options)) ?? {};
        if (options?.keepalive) return;
        if (failed.length) { selected = new Set(failed); draw(); toast(`${failed.length} of ${plural(ids.length)} failed.`); }
        reload(); // the filter counts follow the new labels
      },
      onEnd: () => { if (held === redo) held = () => {}; endToast(h); },
    });
    toast(text, (kbd) => { h.undo(); if (kbd) $('bulkPeople').focus(); }, h);
    if (keyboard) $('status').querySelector('button')?.focus();
  }

  function applyLabels(kind, chosen) {
    const ids = [...selected];
    const added = kind === 'people' ? { attendees: chosen } : { tags: chosen };
    const before = new Map(ids.map((id) => { const r = find(id); return [id, { tags: r?.tags ?? [], attendees: r?.attendees ?? [] }]; }));
    const next = (v) => ({ tags: addLabels(v.tags, added.tags ?? [], exact) ?? v.tags, attendees: addLabels(v.attendees, added.attendees ?? [], ignoreCase) ?? v.attendees });
    const n = ids.length;
    const who = chosen.length === 1 ? chosen[0] : `${chosen.length} people`;
    change({
      ids,
      text: kind === 'people' ? `${who} added to ${plural(n)}.` : `Tagged ${plural(n)}.`,
      apply: () => { for (const [id, v] of before) { const r = find(id); if (r) Object.assign(r, next(v)); } },
      revert: () => { for (const [id, v] of before) { const r = find(id); if (r) Object.assign(r, v); } },
      send: async ({ keepalive } = {}) => {
        if (!keepalive) return addToAll(ids, { added, api });
        // The page is going: no time to read each recording again. Send the values worked out here.
        for (const [id, v] of before) { const body = next(v); api.patch(id, kind === 'people' ? { attendees: body.attendees } : { tags: body.tags }, true).catch(() => {}); }
      },
    });
  }

  const labelKey = (kind) => (kind === 'people' ? 'attendees' : 'tags');
  const labelSame = (kind) => (kind === 'people' ? ignoreCase : exact);
  // Each value that one or more selected recordings have, with the number of those recordings.
  function presentLabels(kind) {
    const counts = new Map();
    for (const r of records()) if (selected.has(r.id)) for (const v of r[labelKey(kind)] ?? []) { const k = kind === 'people' ? v.toLowerCase() : v; const c = counts.get(k) ?? { value: v, count: 0 }; c.count++; counts.set(k, c); }
    return [...counts.values()];
  }
  function removeLabelFromSelected(kind, value) {
    const key = labelKey(kind);
    const same = labelSame(kind);
    const ids = [...selected].filter((id) => find(id)?.[key]?.some((v) => same(v, value)));
    const before = new Map(ids.map((id) => [id, [...find(id)[key]]]));
    const set = (id, list) => { const r = find(id); if (r) r[key] = list; };
    change({
      ids,
      text: `${value} taken off ${plural(ids.length)}.`,
      apply: () => { for (const [id, list] of before) set(id, removeLabel(list, value, same)); },
      revert: () => { for (const [id, list] of before) set(id, list); },
      send: async ({ keepalive } = {}) => {
        if (keepalive) { for (const [id, list] of before) api.patch(id, { [key]: removeLabel(list, value, same) }, true).catch(() => {}); return; }
        const failed = [];
        for (const id of ids) {
          try { // read again: the list on the screen can be old
            const list = (await api.get(id))[key] ?? [];
            if (list.some((v) => same(v, value))) await api.patch(id, { [key]: removeLabel(list, value, same) });
          } catch { failed.push(id); }
        }
        return { failed };
      },
    });
  }

  function confirmDelete() {
    const ids = [...selected];
    const gone = records().filter((r) => ids.includes(r.id));
    change({
      ids,
      text: `${plural(ids.length)} deleted.`,
      apply: () => { setRecords(records().filter((r) => !ids.includes(r.id))); if (ids.includes(paneId())) closeWork(); },
      revert: () => { setRecords([...records(), ...gone.filter((g) => !records().some((r) => r.id === g.id))]); },
      send: async ({ keepalive } = {}) => {
        const failed = [];
        const queue = [...gone];
        const one = async (r) => {
          const res = await fetch('/api/recordings/' + encodeURIComponent(r.id), { method: 'DELETE', keepalive: !!keepalive }).catch(() => null);
          if (res && (res.ok || res.status === 404)) await removeForRecording(r.id); // a 404 is deleted
          else failed.push(r);
        };
        // At most 3 at the same time. A page that goes away has no time to wait for a turn.
        await Promise.all(Array.from({ length: Math.min(keepalive ? queue.length : 3, queue.length) }, async () => { for (let r; (r = queue.shift());) await one(r); }));
        setRecords([...records(), ...failed.filter((g) => !records().some((r) => r.id === g.id))]); // a failed row comes back
        return { failed: failed.map((r) => r.id) };
      },
    });
  }

  // Processed sends at once, as a tick does. Undo sends the opposite for the changed ids.
  $('bulkProcessed').addEventListener('click', async () => {
    const rows = shownNow.filter((r) => selected.has(r.id) && r.state === 'Done' && !r.processedAt);
    if (!rows.length) return;
    flushPending();
    const ids = rows.map((r) => r.id);
    const was = [...selected];
    const mark = (list, on) => { for (const id of list) { const r = find(id); if (r) r.processedAt = on ? new Date().toISOString() : null; } };
    mark(ids, true);
    selected = new Set(); anchor = null;
    openPart('');
    draw();
    toast(`${plural(ids.length)} processed.`, async (kbd) => {
      mark(ids, false);
      selected = new Set(was);
      draw();
      if (kbd) $('bulkPeople').focus();
      const res = await Promise.all(ids.map((id) => patchInOrder(id, { processed: false })));
      if (res.some((r) => !r?.ok)) { toast('Update failed.'); reload(); }
    });
    if (keyboard) $('status').querySelector('button')?.focus();
    const results = await Promise.all(ids.map((id) => patchInOrder(id, { processed: true })));
    const failed = ids.filter((id, i) => !results[i]?.ok);
    if (failed.length) { mark(failed, false); selected = new Set(failed); draw(); toast(`${failed.length} of ${plural(ids.length)} failed.`); }
  });
  // Join sends at once and has no Undo: deleting the joined recording un-joins it.
  const NOT_CONVERTED = ['AwaitingDetails', 'Uploaded', 'Queued', 'Converting'];
  $('bulkJoin').addEventListener('click', async () => {
    const ids = [...selected];
    if (ids.length < 2) { toast('Select 2 or more to join.'); return; }
    const byKeyboard = keyboard;
    flushPending();
    openPart('');
    $('bulkJoin').disabled = true; // a second press would join twice
    const { id, reason } = await joinSelected(ids);
    $('bulkJoin').disabled = false;
    if (!id) {
      toast(joinRefusalText(reason, records().filter((r) => ids.includes(r.id) && NOT_CONVERTED.includes(r.state)).map((r) => r.title)));
      if (byKeyboard) $('bulkJoin').focus(); // the disabled button dropped the focus
      return;
    }
    for (const joined of ids) selected.delete(joined); // rows picked during the request stay selected
    anchor = null;
    draw();
    const link = el('a', 'btn quiet', 'Open');
    link.href = '/recording.html?id=' + encodeURIComponent(id);
    link.addEventListener('click', (e) => {
      const record = find(id);
      if (record && isPlainClick(e) && matchMedia(WIDE).matches) { e.preventDefault(); open(record); }
    });
    toast(`Joined ${ids.length} recordings.`, null, null, link);
    if (byKeyboard) link.focus(); // the focus would be lost
    reload();
  });
  addEventListener('pagehide', () => flushPending({ keepalive: true }));

  function back() {
    if (mode) { const open = PARTS[mode]; openPart(''); $(open).focus(); } else if (selected.size) clearSelection();
  }
  return {
    has: (id) => selected.has(id),
    size: () => selected.size,
    keep: (shown) => { selected = keepShown(selected, shown); },
    redraw: () => held(),
    pick,
    renderBar,
    back,
  };
}
