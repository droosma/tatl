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
