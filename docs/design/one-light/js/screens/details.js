// Details: what the recording is, who was there, how to find it. Save shows when something changed. What you typed stays when you look at another tab.
import { h, field, select, button, perch, actionBar, confirmIn, clip, voice } from '../kit.js';
import { when, minutes } from '../data.js';
import { readingFrame, drafts, guard } from '../reading.js';
import { chipField } from '../chip-field.js';

const LANGUAGES = ['Auto-detect', 'Dutch', 'English', 'German'];
/** A joined recording knows its parts. In the sample data there is one. */
const PARTS = { d2: [{ title: 'Hiring, before the break', recordedAt: new Date(2026, 11, 22, 14).toISOString(), minutes: 19 }, { title: 'Hiring, after the break', recordedAt: new Date(2026, 11, 22, 14, 25).toISOString(), minutes: 14 }] };
const local = (iso) => { const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };

export default {
  route: 'details', title: 'Details', area: 'Reading', layout: 'split', group: 'reading',
  render(root, ctx, { id, at }) {
    const { store } = ctx, rec = store.get(id);
    if (!rec) return root.append(h('h1', 'This recording is gone'), h('p.meta', 'It was deleted.'), button({ label: 'All recordings', onClick: () => ctx.go('home') }));
    const d = drafts(rec), waits = rec.state === 'AwaitingDetails', was = { title: rec.title, typeId: rec.typeId ?? '', people: rec.people, tags: rec.tags, recordedAt: local(rec.recordedAt), language: rec.language }, now = d.form ?? { ...was, people: [...was.people], tags: [...was.tags] };
    const { body } = readingFrame(root, ctx, rec, 'details', { acts: false }), dirty = () => JSON.stringify(now) !== JSON.stringify(was) || Boolean(people.half() || tags.half()); let gone = false;
    const check = guard(ctx, rec, () => !gone && dirty(), 'Your changes'); ctx.onLeave(() => { d.form = !gone && JSON.stringify(now) !== JSON.stringify(was) ? now : null; });
    const change = (k) => (v) => { now[k] = v; if (k === 'title') { title.removeAttribute('data-wrong'); wrong.hidden = true; } paint(); };
    const wrong = h('p.r-wrong', { role: 'alert', hidden: true }, 'Give it a title.'), title = field({ label: 'Title', value: now.title, onInput: change('title') }); title.append(wrong);
    const typed = store.types.some((t) => t.id === was.typeId) || !was.typeId, type = select({ label: 'Type', value: now.typeId, options: [['', 'Choose later'], ...store.types.map((t) => [t.id, t.name]), ...(typed ? [] : [[was.typeId, 'A type that is deleted']])], onChange: change('typeId') });
    const people = chipField({ label: 'People', value: now.people, options: () => store.people, placeholder: 'Add a name', onChange: (v) => change('people')([...v]) }), tags = chipField({ label: 'Tags', value: now.tags, options: () => store.tags, placeholder: 'Add a tag', onChange: (v) => change('tags')([...v]) });
    const recorded = field({ label: 'Recorded', type: 'datetime-local', value: now.recordedAt, onInput: change('recordedAt') }), language = select({ label: 'Language', value: now.language, options: LANGUAGES, onChange: (v) => { change('language')(v); help.textContent = helpText(); } });
    const helpText = () => rec.state === 'Done' && now.language !== was.language ? 'After Save I ask if I should listen again in this language.' : 'Choose one when you know it. Else I find out by myself.', help = h('p.help', helpText()); language.append(help);
    const parts = rec.parts ?? PARTS[rec.id], bin = button({ label: 'Delete recording', icon: 'trash', kind: 'text', cls: 'bin-text', onClick: () => confirmIn(bin, { question: `Delete “${rec.title}”? The audio, the transcript and the text go.`, onYes: () => { gone = true; const undo = store.remove(rec.id); ctx.narrow() ? ctx.go('home') : ctx.next(rec.id); ctx.toast(`${rec.title} is deleted.`, { undo: () => { undo(); ctx.open(rec); } }); } }) });
    const form = h('form.details-form', { onsubmit: (e) => { e.preventDefault(); save(); } }, waits && h('div.details-says', voice('I am waiting for you to save the details.')), title, type, people, tags, h('div.details-two', recorded, language), h('button', { type: 'submit', class: 'vh', tabindex: '-1', 'aria-hidden': 'true' }),
      parts && h('section.details-parts', h('h3', 'Joined from'), h('ol', parts.map((p, i) => { const c = clip({ label: p.title, seconds: 5, seed: 5 + i * 6, bars: 24, onLevel: ctx.fairy.hear }); return h('li', c.play, h('span.main', h('span.title', p.title), h('span.meta', `${when(p.recordedAt)}, ${minutes(p.minutes)}`)), c.wave); }))));
    const slots = { title: slot(title), people: slot(people) }; function slot(f) { const p = h('span.title-perch', perch(36)); f.querySelector('label').append(p); return p.firstChild; }
    body.append(h('div.details', form, h('div.details-end', bin)));

    const barPerch = perch(36);
    function paint() {
      const changed = dirty(); check(); if (!changed && !waits) { paint.on = false; ctx.bar(null); return ctx.seat(null); }
      if (!paint.on) ctx.bar(actionBar({ status: h('span.bar-says', barPerch, h('span', '')), actions: [paint.back = button({ label: 'Put it back', kind: 'text', onClick: () => { d.form = null; Object.assign(now, was); gone = true; ctx.refresh(); } }), button({ label: waits ? 'Save and start' : 'Save', kind: 'primary', onClick: save })] }));
      paint.on = true; barPerch.nextSibling.textContent = changed ? 'Not saved yet' : 'I start when you save.'; paint.back.hidden = !changed;
      if (waits) return ctx.seat(!now.title.trim() ? slots.title : !now.people.length ? slots.people : barPerch, 'ask', { size: 36 }); ctx.seat(barPerch, 'rest', { size: 36 });
    }
    function save() {
      for (const f of [people, tags]) if (f.half()) f.control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      if (!now.title.trim()) { wrong.hidden = false; title.setAttribute('data-wrong', ''); title.control.focus(); return ctx.fairy.act('shake'); }
      for (const [k, all] of [['people', store.people], ['tags', store.tags]]) for (const n of now[k]) if (!all.some((x) => x.name === n)) all.push({ name: n, count: 1 });
      const patch = { title: now.title.trim(), typeId: now.typeId || null, people: now.people, tags: now.tags, recordedAt: now.recordedAt ? new Date(now.recordedAt).toISOString() : rec.recordedAt, language: now.language };
      if (rec.state === 'Done') { if (patch.typeId && patch.typeId !== rec.typeId) patch.outdated = true; if (patch.language !== rec.language) patch.languageChanged = true; }
      gone = true; d.form = null; if (waits) patch.state = 'Queued'; store.update(rec.id, patch); ctx.toast('Saved.'); if (waits) return ctx.open(rec);
      ctx.refresh(); ctx.fairy.act('nod'); if (patch.outdated || patch.languageChanged) ctx.go('read', { id: rec.id });
    }
    paint(); if (at === 'tags') ctx.later(() => tags.control.focus({ preventScroll: true }), 60);
  },
};
