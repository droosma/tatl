// The access requests: the calls of the profile menu and the Users page. A person is found by provider and id, never by name.
export const REQUESTS = '/api/access-requests';
export const answerRequest = (person, add) => fetch(`${REQUESTS}/${encodeURIComponent(person.provider)}/${encodeURIComponent(person.id)}`,
  { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ add }) });

// The menu and the page both show who asks. The one that changed the list tells the other, so that it reads again.
export const ACCESS_CHANGED = 'tatl:access';
export const tellAccess = (doc, by) => doc.dispatchEvent?.(new CustomEvent(ACCESS_CHANGED, { detail: by }));
