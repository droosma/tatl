// Pure logic of the output types on the Settings page. `api(method, path, body)` returns a fetch Response.
// Returns { ok: true, response } or the 400 field errors { name, instructions, statusLine } (each a text or undefined).
export async function save(form, { api }) {
  const body = { name: form.name, instructions: form.instructions, statusLine: form.statusLine ?? '' };
  const response = form.id ? await api('PUT', `/api/types/${form.id}`, body) : await api('POST', '/api/types', body);
  if (response.ok) return { ok: true, response };
  if (response.status !== 400) return { name: 'Save failed.' };
  const { errors = {} } = await response.json();
  return { name: errors.name?.[0], instructions: errors.instructions?.[0], statusLine: errors.statusLine?.[0] };
}

export async function copy(id, { api }) {
  const response = await api('POST', `/api/types/${id}/copy`);
  return { ok: response.ok, type: response.ok ? await response.json() : null };
}

export async function remove(id, { api }) {
  const response = await api('DELETE', `/api/types/${id}`);
  if (response.status === 409) return { inUse: (await response.json()).recordings };
  return { ok: response.ok };
}
