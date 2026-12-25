// The fairy loads after the first paint: her modules are no part of it, and she moves nothing on the page.
/** The module of lib/light.js, for a page that seats her. */
export const light = new Promise((resolve) => {
  new PerformanceObserver((list, observer) => {
    observer.disconnect();
    resolve(import('/lib/light.js'));
  }).observe({ type: 'paint', buffered: true });
});

/** The button of a save that worked reads "Saved" for a moment, and she cheers. */
export function saved(button) {
  button.dataset.label ??= button.textContent;
  button.textContent = '\u2713 Saved';
  setTimeout(() => {
    if (button.dataset.label === undefined) return; // an earlier save of this button put it back
    button.textContent = button.dataset.label;
    delete button.dataset.label;
  }, 2500);
  light.then(({ act }) => act('celebrate'));
}
