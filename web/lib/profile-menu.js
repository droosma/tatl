export const displayName = (me) => me?.displayName || `github:${me?.userId}`;

// Fills the name and closes the menu on Escape (focus returns to the summary) and on a click outside it.
export function initProfileMenu({ details, doc = document, me }) {
  details.querySelector('.who strong').textContent = displayName(me);
  const close = () => { details.open = false; };
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !details.open) return;
    close();
    details.querySelector('summary').focus();
  });
  doc.addEventListener('click', (e) => { if (!details.contains(e.target)) close(); });
  return { close };
}
