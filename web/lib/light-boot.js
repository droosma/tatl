// The fairy loads after the first paint: her modules are no part of it, and she moves nothing on the page.
/** The module of lib/light.js, for a page that seats her. */
export const light = new Promise((resolve) => {
  new PerformanceObserver((list, observer) => {
    observer.disconnect();
    resolve(import('/lib/light.js'));
  }).observe({ type: 'paint', buffered: true });
});
