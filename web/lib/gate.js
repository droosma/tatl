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
