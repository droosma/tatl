import { expiresSoon } from './claude-expiry.js';
const $ = (id) => document.getElementById(id);
async function load() {
  const response = await fetch('/api/settings/speech');
  if (response.status === 401) { $('current').textContent = 'Sign in on the home page first.'; return; }
  if (response.status === 403) { $('current').textContent = 'This user is not allowed.'; return; }
  if (response.status === 404) { $('current').textContent = 'Not set.'; return; }
  const c = await response.json();
  $('current').textContent = `${c.endpoint} ••••${c.keyLast4}`;
  $('endpoint').value = c.endpoint;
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
  if (response.status === 404) { $('claude-current').textContent = 'Not set.'; return; }
  if (!response.ok) { $('claude-current').textContent = 'Could not load the Claude settings.'; return; }
  const c = await response.json();
  $('claude-current').textContent = `••••${c.tokenLast4}, model ${c.model}. Expires about ${new Date(c.expiresAbout).toLocaleDateString()}.`;
  $('claude-model').value = c.model;
  if (expiresSoon(c.expiresAbout)) $('claude-warning').textContent = 'The token expires soon. Run claude setup-token and save the new token.';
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
