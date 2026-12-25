// The fairy loads after the first paint: her modules are no part of it, and she moves nothing on the page.
// Only this module imports them (light-boot.test.js).
const painted = new Promise((resolve) => {
  new PerformanceObserver((list, observer) => {
    observer.disconnect();
    resolve();
  }).observe({ type: 'paint', buffered: true });
});

/** The module of lib/light.js, for a page that seats her. Calls made before it is there run in turn, so the last seat wins. */
export const light = painted.then(() => import('/lib/light.js'));

/** The modules that fly and draw her, for the views of gate.js, which have their own canvases. */
export const gateLight = () => painted.then(() => Promise.all([import('/lib/light-flight.js'), import('/lib/light-body.js')]));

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
