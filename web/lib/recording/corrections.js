// The corrections card: what Claude changed or doubted, with a play button and an edit form per line.
import { viewModel, correctionRows, doubtRows, correctionSummary, joinLine, splitLine } from '/lib/status.js';
import { celebrate } from '/lib/fairy.js';
import { html, el as node, button } from '/lib/recording/dom.js';

const MARKUP = `<section id="corrections" class="card" hidden>
  <details id="correctionsBox">
    <summary><span id="correctionCount"></span></summary>
    <p id="gaps" class="meta" role="status" hidden></p>
    <p id="noCorrections" hidden>No corrections. The machine heard it right.</p>
    <p id="correctionNote" class="meta" role="status" hidden><span id="correctionNoteText"></span> <button id="rewrite" type="button" hidden>Write output again</button></p>
    <p id="clipError" class="meta" role="alert"></p>
    <table id="correctionTable" hidden><thead><tr><th>Line</th><th>Before</th><th>After</th><th><span class="vh">Edit</span></th></tr></thead><tbody></tbody></table>
  </details>
</section>`;

export const corrections = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  let canEditNow = true, saving = false, saved = null;
  const setEditable = () => {
    for (const b of $('correctionTable').querySelectorAll('[data-needs-edit]')) b.disabled = !canEditNow;
  };
  const needsEdit = (b) => { b.dataset.needsEdit = '1'; return b; };
  const rowMsg = (td, text, cls) => {
    td.querySelector('.edit-msg')?.remove();
    if (text) td.append(Object.assign(node('span', text, `edit-msg ${cls}`), cls === 'err' ? { role: 'alert' } : { role: 'status' }));
  };
  const saveEdit = async (r, method, body, btn, td) => {
    if (saving) return; // a second press must not send a second request
    saving = true; saved = null;
    rowMsg(td, '');
    btn?.setAttribute('aria-busy', 'true');
    if (btn) btn.disabled = true;
    const path = `${ctx.url()}/corrections/${r.line}${method === 'DELETE' ? '/edit' : ''}`;
    try {
      const res = await ctx.fetch(path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      if (!res.ok) { rowMsg(td, res.status === 409 ? 'Not saved. I am working on this recording. Try again when I am done.' : 'Not saved. Try again.', 'err'); return; }
      if (btn) celebrate('saved', btn);
      saved = { line: r.line, doubt: !!r.doubt };
      $('correctionTable').querySelector('.edit-form')?.remove();
      await ctx.poll(); // refreshes the table and the outdated-output notice; no Claude call
    } catch {
      rowMsg(td, 'Not saved. Try again.', 'err');
    } finally {
      saving = false;
      btn?.removeAttribute('aria-busy');
      if (btn) btn.disabled = !canEditNow;
    }
  };
  const editCell = (td, r) => {
    const { text } = splitLine(r.after);
    const input = Object.assign(document.createElement('input'), { value: text, ariaLabel: `Line ${r.line} after text` });
    const save = () => { const v = input.value.trim(); if (v) saveEdit(r, 'PUT', { after: joinLine(r.after, v) }, saveBtn, td); };
    const cancel = () => renderCells(td, r);
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (canEditNow) save(); } else if (e.key === 'Escape') cancel(); };
    const form = node('div', '', 'edit-form');
    const saveBtn = needsEdit(button('Save', save, 'primary'));
    form.append(input, saveBtn, button('Cancel', cancel));
    if (!r.doubt) form.append(needsEdit(button('Use original', () => saveEdit(r, 'PUT', { revert: true }, null, td)))); // a doubt has no Claude change to go back to
    if (r.edit) form.append(needsEdit(button('Undo my edit', () => saveEdit(r, 'DELETE', null, null, td))));
    td.replaceChildren(form);
    setEditable();
    input.focus();
  };
  const renderCells = (td, r) => {
    td.replaceChildren(r.note ?? r.after);
    if (r.mark) td.append(node('span', r.mark, 'mark'));
    if (r.doubt && r.edit) td.append(needsEdit(button('Undo', () => saveEdit(r, 'DELETE', null, null, td))));
    if (saved && saved.line === r.line && saved.doubt === !!r.doubt) rowMsg(td, 'Saved.', 'ok');
  };

  const update = async (rec) => {
    const available = viewModel(rec).showCorrectedDownload;
    el.hidden = !available;
    if (!available) return;
    // Reserve the space while the first answer is on its way, so a late answer pushes nothing.
    const first = !$('correctionCount').textContent;
    el.classList.toggle('pending', first);
    let file;
    try {
      const res = await ctx.get(ctx.url() + '/corrections');
      if (!res.ok) return;
      file = await res.json();
    } finally { el.classList.remove('pending'); }
    canEditNow = file.canEdit !== false;
    const outdated = rec?.state === 'Done' && rec.outputOutdated === true;
    $('correctionNote').hidden = canEditNow && !outdated;
    $('correctionNoteText').textContent = !canEditNow ? 'I am working on this recording. You can edit when I am done.' : outdated ? 'The transcript is updated. The output still has the old text.' : '';
    $('rewrite').hidden = !(canEditNow && outdated);
    setEditable();
    if ($('correctionTable').querySelector('.edit-form')) return; // a refresh must not wipe an open edit
    const { rows: changes, gapsText } = correctionRows(file);
    const doubts = doubtRows(file.doubts).map((d) => ({
      ...d, doubt: true, edit: d.state === 'fixed' ? 'edited' : null, mark: d.state === 'fixed' ? 'Fixed by you' : 'Not fixed',
      note: d.state === 'fixed' ? undefined : `Heard “${d.heard}”, likely ${d.likely ? `“${d.likely}”` : 'Unclear'}`,
    }));
    const rows = [...changes, ...doubts];
    $('gaps').hidden = !gapsText;
    $('gaps').textContent = gapsText ?? '';
    $('correctionCount').textContent = correctionSummary(changes.length, doubts.length);
    $('noCorrections').hidden = rows.length > 0;
    $('correctionTable').hidden = rows.length === 0;
    $('correctionTable').tBodies[0].replaceChildren(...rows.map((r) => {
      const tr = document.createElement('tr');
      tr.append(node('td', r.line ?? ''), node('td', r.before));
      const after = tr.appendChild(document.createElement('td'));
      renderCells(after, r);
      const pencil = needsEdit(button('', () => editCell(after, r), 'edit-btn'));
      pencil.ariaLabel = `Edit line ${r.line}`;
      pencil.append(node('span', '', 'glyph g-edit'));
      pencil.firstChild.setAttribute('aria-hidden', 'true');
      tr.appendChild(node('td', '', 'edit-cell')).append(...(r.line == null ? [] : [ctx.player.playButton(r.line, el, $('clipError'), '', 'corrections')]), ...(r.canEdit === false ? [] : [pencil]));
      return tr;
    }));
    setEditable();
  };

  $('rewrite').addEventListener('click', () => ctx.$('retry').click(), { signal: ctx.signal }); // same handler and confirm as Retry
  return { el, update, destroy() {} };
};
