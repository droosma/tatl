// What the list kept for the next page is per user (see profile-menu.js): a 401 or a denial removes it.
const forgetKept = () => { sessionStorage.removeItem('tatl.peek'); sessionStorage.removeItem('tatl.list'); };
// Shared boot check for pages behind login. Returns the principal, or null when the page must not run.
export async function checkSession(fetchFn = fetch, loc = location) {
  let response;
  try { response = await fetchFn('/.auth/me'); } catch { return { state: 'offline' }; }
  if (response.status === 401) {
    return { state: 'login', url: '/.auth/login/github?post_login_redirect_uri=' + encodeURIComponent(loc.pathname + loc.search) };
  }
  if (response.status === 403) return { state: 'denied' };
  if (!response.ok) return { state: 'offline' };
  return { state: 'ok', principal: await response.json() };
}

// The page starts with <body hidden>; this shows it once the check passes. Resolves true when the page may run.
export async function guard() {
  const s = await checkSession();
  if (s.state === 'login') { forgetKept(); location.replace(s.url); return false; }
  if (s.state === 'denied') {
    forgetKept();
    for (const el of document.body.children) el.hidden = el.tagName !== 'HEADER';
    const p = document.createElement('p');
    p.textContent = 'This account has no access.';
    document.body.append(p);
    document.body.hidden = false;
    return false;
  }
  if (s.state === 'ok') globalThis.tatlUser = s.principal;
  if (s.state === 'ok') (await import('/lib/profile-menu.js')).initProfileMenu({ details: document.querySelector('details.profile'), me: s.principal });
  // offline: the PWA keeps working for local recordings; the API still enforces auth.
  document.body.hidden = false;
  return true;
}
