// The marker of a state: a ground and a sign (docs/design/one-light/js/kit.js). Ask, think and trouble have their own
// outline; listen, done and sleep are circles. In grey the sign and the words of the row keep the states apart. Colors come from [data-mood] in CSS: the pages allow no style attributes.
const NS = 'http://www.w3.org/2000/svg';
const ROUND = 'M16 2.5a13.5 13.5 0 1 1 0 27 13.5 13.5 0 0 1 0-27Z';
const GROUND = {
  ask: 'M16 3c7.5 0 13 5.1 13 11.7S23.5 26.4 16 26.4c-1.3 0-2.5-.1-3.7-.4L6.4 29.3c-.6.3-1.2-.2-1-.8l1.3-4.7C4.3 21.6 3 18.4 3 14.7 3 8.1 8.5 3 16 3Z',
  listen: ROUND,
  think: 'M10.5 3.5h11A8 8 0 0 1 29.5 11.5v9a8 8 0 0 1-8 8h-15a3.5 3.5 0 0 1-3.5-3.5V11.5a8 8 0 0 1 7.5-8Z',
  done: 'M16 4a12 12 0 1 1 0 24 12 12 0 0 1 0-24Z',
  trouble: 'M13.3 3.6a3.8 3.8 0 0 1 5.4 0l9.7 9.7a3.8 3.8 0 0 1 0 5.4l-9.7 9.7a3.8 3.8 0 0 1-5.4 0l-9.7-9.7a3.8 3.8 0 0 1 0-5.4Z',
  sleep: ROUND,
};
// Signs on a 20 px grid.
const SIGN = {
  question: 'M7 7.3A3 3 0 0 1 10 4.5c1.8 0 3.1 1.1 3.1 2.7 0 2.2-3.1 2.3-3.1 4.5M10 15.2h.01',
  people: 'M7.5 9.6a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4ZM2.5 15.8c.5-2.4 2.5-3.7 5-3.7s4.5 1.3 5 3.7M12.8 4.5a2.6 2.6 0 0 1 0 4.9M14.3 12.3c1.7.4 2.9 1.6 3.2 3.5',
  page: 'M5.5 3.5h6L15 7v9a.6.6 0 0 1-.6.6H5.6A.6.6 0 0 1 5 16V4a.5.5 0 0 1 .5-.5ZM11.5 3.5V7H15M7.5 10.5h5M7.5 13.3h3',
  edit: 'M4 16l.8-3.4L13.4 4a1.4 1.4 0 0 1 2 0l.6.6a1.4 1.4 0 0 1 0 2L7.4 15.2 4 16ZM12 5.5L14.5 8',
  bars: 'M4 8.5v3M7 6v8M10 3.8v12.4M13 7v6M16 8.5v3',
  pen: 'M4 13.5L12.3 5a1.2 1.2 0 0 1 1.7 0l1 1a1.2 1.2 0 0 1 0 1.7L7 15.7l-3.4.7.4-2.9ZM11 16.5h5.5',
  check: 'M4 10.6l4 4 8-9',
  mark: 'M10 4.5v7M10 15.2h.01',
  key: 'M7 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM10.5 10h6.5v2.5M14 10v2',
  moon: 'M15.8 12.1A6.5 6.5 0 0 1 7.9 4.2a6.5 6.5 0 1 0 7.9 7.9Z',
};

const node = (tag, attrs) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

/** The <svg> of marker() from row-text.js, 32 px. Decoration: the words of the row carry the state. */
export function markerSvg({ mood, shape }) {
  const k = shape === 'moon' ? 1.05 : 0.96;
  const at = 16 - 10 * k;
  const svg = node('svg', { viewBox: '0 0 32 32', width: 32, height: 32, class: 'marker', 'data-mood': mood, 'data-shape': shape, 'aria-hidden': 'true' });
  svg.append(
    node('path', { d: GROUND[mood], class: 'marker-ground' }),
    node('path', { d: SIGN[shape], class: 'marker-sign', transform: `translate(${at} ${mood === 'ask' ? at - 1.2 : at}) scale(${k})` }),
  );
  return svg;
}
