fetch('/.auth/me').then(async (response) => {
  const user = document.getElementById('user');
  if (response.status === 401) {
    const link = document.createElement('a');
    link.href = '/.auth/login/github?post_login_redirect_uri=/';
    link.textContent = 'Sign in with GitHub';
    user.append(link);
  } else if (response.ok) {
    const me = await response.json();
    user.textContent = me.displayName ?? me.userId;
    const list = await fetch('/api/recordings');
    if (list.status === 403) { document.getElementById('denied').hidden = false; return; }
    if (!list.ok) { user.append(' (recordings did not load)'); return; }
    const rows = await list.json();
    const ul = document.getElementById('recordings');
    for (const r of rows) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = '/recording.html?id=' + encodeURIComponent(r.id);
      a.textContent = r.title;
      li.append(a, ` — ${new Date(r.recordedAt ?? r.uploadedAt).toLocaleString()} — `);
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = r.state;
      li.append(badge);
      ul.append(li);
    }
  }
});
