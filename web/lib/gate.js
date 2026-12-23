// Which view the home page shows. 'app' is the normal page; 'signin' and 'denied' replace it whole.
export const viewForSession = (state) => ({ login: 'signin', denied: 'denied' })[state] ?? 'app';
export const viewForList = (status) => ({ 401: 'signin', 403: 'denied' })[status] ?? 'app';

// The page starts with data-view="wait": nothing shows until the first answer (see css/signin.css).
// 'slow' is a wait that takes long: only the top bar with the files on this device and one neutral line.
export function showView(view, doc = document) {
  if (view === 'app') delete doc.body.dataset.view; else doc.body.dataset.view = view;
  doc.getElementById('gate').hidden = view === 'app' || view === 'slow';
  doc.getElementById('signin').hidden = view !== 'signin';
  doc.getElementById('noAccess').hidden = view !== 'denied';
}

const ACCESS = '/api/access-request';

// The no access view: asks for access for the person of the login. The button shows only after the first answer,
// so that it does not flash for a person who asked earlier or who is blocked.
export async function startAccessRequest(doc = document, fetchFn = fetch) {
  const $ = (id) => doc.getElementById(id);
  const button = $('askAccess');
  // 'none', 'asked' or 'blocked'
  const show = (state) => {
    button.hidden = state !== 'none';
    $('noAccessText').hidden = state === 'asked';
    $('noAccessAsked').hidden = state !== 'asked';
    if (state === 'asked') $('noAccessTitle').textContent = 'I asked the admin';
  };
  let busy = false;
  button.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    $('askError').hidden = true;
    const response = await fetchFn(ACCESS, { method: 'POST' }).catch(() => null);
    busy = false;
    // 409: added meanwhile, so the advice to reload is right. 403: blocked.
    if (response?.ok || response?.status === 409) { show('asked'); $('noAccessTitle').focus(); }
    else if (response?.status === 403) show('blocked');
    else $('askError').hidden = false;
  });
  // Without an answer the button shows: a press then tells whether asking works.
  const response = await fetchFn(ACCESS).catch(() => null);
  const answer = response?.ok ? await response.json().catch(() => null) : null;
  show(answer?.state ?? 'none');
}
