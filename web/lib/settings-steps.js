// Pure helpers for the "Pipeline steps" section of the Settings page.
export function stepRows(apiRows) {
  return apiRows.map(({ step, label, enabled, model, canSwitchOff }) => ({ step, label, enabled, model, canSwitchOff }));
}

export function stepPayload(form) {
  return { enabled: form.enabled, model: form.model.trim() };
}

// The API answers 400 { errors: ["model: ...", "enabled: ..."] }. Returns { model?, enabled? }.
export function stepErrors(errors) {
  const out = {};
  for (const e of errors ?? []) {
    const [field, ...rest] = e.split(': ');
    out[rest.length ? field : 'model'] = rest.length ? rest.join(': ') : e;
  }
  return out;
}
