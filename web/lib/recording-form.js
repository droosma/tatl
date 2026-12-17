const list = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

export const LOCALE_OPTIONS = [
  { value: 'nl-NL,en-US', text: 'Auto-detect (Dutch or English)' },
  { value: 'nl-NL', text: 'Dutch' },
  { value: 'en-US', text: 'English (US)' },
  { value: 'en-GB', text: 'English (UK)' },
  { value: 'de-DE', text: 'German' },
  { value: 'fr-FR', text: 'French' },
];

/** The option list for a stored locales value: a value outside the list is kept as one extra option and selected. */
export function localeChoices(stored) {
  const value = list(stored ?? '').join(',') || LOCALE_OPTIONS[0].value;
  const known = LOCALE_OPTIONS.some((o) => o.value === value);
  return { options: known ? LOCALE_OPTIONS : [...LOCALE_OPTIONS, { value, text: value }], value };
}

/** Form values -> PATCH payload. Attendees and tags are arrays from the chip editors. */
export function toPayload(values) {
  return {
    recordedAt: values.recordedAt ? new Date(values.recordedAt).toISOString() : null,
    clearRecordedAt: !values.recordedAt,
    title: values.title.trim(),
    attendees: values.attendees,
    tags: values.tags,
    locales: list(values.locales).join(','),
    typeId: values.type || undefined,
    clearTypeId: !values.type,
  };
}

/** Type options for a select: "Choose later" first. The add page passes selectOnly: with exactly one type and no current one, that type is selected. A current type that is not in the list shows as one extra "(deleted)" option. */
export function typeChoices(types, current, selectOnly = false) {
  const options = [{ value: '', text: 'Choose later' }, ...types.map((t) => ({ value: t.id, text: t.name }))];
  if (current && !types.some((t) => t.id === current)) options.push({ value: current, text: '(deleted)' });
  return { options, value: current ?? (selectOnly && types.length === 1 ? types[0].id : '') };
}

/** Fills a type select from GET /api/types. A failed load leaves only "Choose later". */
export async function fillTypes(select, current, selectOnly = false) {
  const res = await fetch('/api/types').catch(() => null);
  const { options, value } = typeChoices(res?.ok ? await res.json() : [], current, selectOnly);
  select.replaceChildren(...options.map((o) => new Option(o.text, o.value)));
  select.value = value;
}

const pad = (n) => String(n).padStart(2, '0');

/** Recording from the API -> form values. recordedAt becomes the local "yyyy-MM-ddTHH:mm:ss" of a datetime-local input. */
export function toForm(recording) {
  const d = recording.recordedAt ? new Date(recording.recordedAt) : null;
  return {
    recordedAt: d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` : '',
    title: recording.title,
    attendees: recording.attendees,
    tags: recording.tags,
    locales: recording.locales,
    type: recording.typeId ?? '',
  };
}

/** A ValidationProblem body -> { field: message }. Field names are lower-case. */
export function fieldErrors(problem) {
  return Object.fromEntries(Object.entries(problem?.errors ?? {}).map(([k, v]) => [k.toLowerCase(), v.join(' ')]));
}
