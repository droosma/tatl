// The fairy loads after the first paint: her modules are no part of it, and she moves nothing on the page.
new PerformanceObserver((list, observer) => {
  observer.disconnect();
  import('/lib/light.js');
}).observe({ type: 'paint', buffered: true });
