// The header names the page once its h1 is scrolled out of sight. It is for the eye only (aria-hidden): the h1 is read already.
export function topTitle(h1, target) {
  const under = target.closest('header')?.offsetHeight || 56; // a hidden page has no height yet: the phone row
  const write = () => { target.textContent = h1.textContent; };
  const words = new MutationObserver(write); // the recording page and the add sheet write their heading later
  words.observe(h1, { childList: true, characterData: true, subtree: true });
  const eye = new IntersectionObserver((entries) => {
    const { isIntersecting, boundingClientRect: r } = entries.at(-1);
    target.toggleAttribute('data-shown', !isIntersecting && r.height > 0 && r.top < under); // above the screen, not below it
  }, { rootMargin: `-${under}px 0px 0px` });
  const askAgain = new ResizeObserver(() => { eye.unobserve(h1); eye.observe(h1); });
  askAgain.observe(h1);
  write();
  return () => { askAgain.disconnect(); eye.disconnect(); words.disconnect(); target.removeAttribute('data-shown'); };
}
