// What the list keeps for the next page (see index-page.js) is per user: sign-out and a 401 remove it.
export const forgetKept = () => { sessionStorage.removeItem('tatl.peek'); sessionStorage.removeItem('tatl.list'); };
export const userKey = (me) => `${me?.provider}:${me?.userId}`;
export const displayName = (me) => me?.displayName || `github:${me?.userId}`;

// Fills the name and closes the menu on Escape (focus returns to the toggle) and on a click outside it.
export function initProfileMenu({ details, doc = document, me }) {
  details.querySelector('.who strong').textContent = displayName(me);
  details.querySelector('form')?.addEventListener('submit', forgetKept);
  const close = () => { details.open = false; };
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !details.open) return;
    close();
    details.querySelector('summary').focus();
  });
  doc.addEventListener('click', (e) => { if (!details.contains(e.target)) close(); });
  return { close };
}
