import { stateView } from '/lib/status.js';
import { addToOutbox } from '/lib/outbox.js';

const when = (r) => new Date(r.recordedAt ?? r.uploadedAt).toLocaleString(undefined,
  { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const $ = (id) => document.getElementById(id);

function rowFor(r) {
  const view = stateView(r.state);
  const li = document.createElement('li');
  const a = el('a', 'row');
  a.href = '/recording.html?id=' + encodeURIComponent(r.id);
  const orb = el('span', `orb tone-${view.tone}`);
  orb.append(el('span', `glyph g-${view.glyph}`));
  orb.firstChild.setAttribute('aria-hidden', 'true');
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', r.title), el('span', 'row-meta', when(r)));
  a.append(orb, main, el('span', `chip tone-${view.tone}`, view.chip));
  li.append(a);
  return li;
}

// The same steps as share() in web/sw.js, without the service worker.
$('pick').addEventListener('change', async (event) => {
  const ids = [];
  for (const file of event.target.files) ids.push(await addToOutbox(file));
  if (ids.length) location.href = `/recording.html?local=${ids[0]}`;
});

fetch('/.auth/me').then(async (response) => {
  const user = $('user');
  if (response.status === 401) {
    const link = document.createElement('a');
    link.href = '/.auth/login/github?post_login_redirect_uri=/';
    link.textContent = 'Sign in with GitHub';
    user.append(link);
  } else if (response.ok) {
    const me = await response.json();
    user.textContent = `Signed in as ${me.displayName ?? me.userId}`;
    const list = await fetch('/api/recordings');
    if (list.status === 403) { $('denied').hidden = false; return; }
    if (!list.ok) { $('loadError').hidden = false; return; }
    const rows = await list.json();
    $('recordings').append(...rows.map(rowFor));
    $('add').hidden = false;
    $('empty').hidden = rows.length > 0;
  }
});
