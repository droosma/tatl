import { expiresSoon } from './claude-expiry.js';
import { formatWhen } from './status.js';
const $ = (id) => document.getElementById(id);
// ok: the connection is set. Not ok: not set, load error, or the Claude token expires soon.
function mark(row, ok) {
  row.className = 'current ' + (ok ? 'tone-ok' : 'tone-attn');
  row.querySelector('.orb').hidden = false;
  row.querySelector('.glyph').className = 'glyph ' + (ok ? 'g-done' : 'g-blocked');
}
async function load() {
  const response = await fetch('/api/settings/speech');
  if (response.status === 401) { $('current').textContent = 'Sign in on the home page first.'; mark($('speechRow'), false); return; }
  if (response.status === 403) { $('current').textContent = 'This user is not allowed.'; mark($('speechRow'), false); return; }
  if (response.status === 404) { $('current').textContent = 'Not set. I cannot hear without it.'; mark($('speechRow'), false); return; }
  const c = await response.json();
  $('current').textContent = `${c.endpoint} ••••${c.keyLast4}`;
  $('endpoint').value = c.endpoint;
  mark($('speechRow'), true);
}
$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/settings/speech', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: $('endpoint').value, key: $('key').value }),
  });
  $('status').textContent = response.ok ? 'Saved.' : 'Rejected: use an https Azure Speech endpoint and a key of 16 to 128 characters without spaces.';
  if (response.ok) { $('key').value = ''; await load(); }
});
$('delete').addEventListener('click', async () => {
  if (!confirm('Delete the Speech connection and key?')) return;
  const response = await fetch('/api/settings/speech', { method: 'DELETE' });
  $('status').textContent = response.ok ? 'Deleted.' : 'Delete failed.';
  if (response.ok) { $('endpoint').value = ''; await load(); }
});
load();

async function loadClaude() {
  const response = await fetch('/api/settings/claude');
  $('claude-warning').textContent = '';
  if (response.status === 404) { $('claude-current').textContent = 'Not set. I cannot tattle without it.'; mark($('claudeRow'), false); return; }
  if (!response.ok) { $('claude-current').textContent = 'Could not load the Claude settings.'; mark($('claudeRow'), false); return; }
  const c = await response.json();
  $('claude-current').textContent = `••••${c.tokenLast4}, model ${c.model}. Expires about ${formatWhen(c.expiresAbout, false)}.`;
  $('claude-model').value = c.model;
  const soon = expiresSoon(c.expiresAbout);
  if (soon) $('claude-warning').textContent = 'The token expires soon. Run claude setup-token and save the new token.';
  mark($('claudeRow'), !soon);
}
$('claude-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/settings/claude', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: $('claude-token').value || null, model: $('claude-model').value || null }),
  });
  if (!response.ok) { $('claude-status').textContent = 'Rejected: save a token first, and use a lowercase model name such as haiku.'; return; }
  const { requeued } = await response.json();
  $('claude-token').value = '';
  await loadClaude();
  $('claude-status').textContent = `Saved. ${requeued} recordings queued again.`;
});
$('claude-delete').addEventListener('click', async () => {
  if (!confirm('Delete the Claude token and model?')) return;
  const response = await fetch('/api/settings/claude', { method: 'DELETE' });
  $('claude-status').textContent = response.ok ? 'Deleted.' : 'Delete failed.';
  if (response.ok) await loadClaude();
});
loadClaude();
