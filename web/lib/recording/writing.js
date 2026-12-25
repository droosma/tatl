// Under the stage while the text is written: the headings of the coming text with grey lines, and after questions each answer as a
// label that she carries to a line. A picture of the work, not the text: no words in the lines and nothing says that a part is ready.
// It repeats at most three times and then rests. Ported from docs/design/one-light/js/screens/write.js.
import { html } from '/lib/recording/dom.js';
import { light } from '/lib/light-boot.js';

const WORD_MS = 150, PAUSE_MS = 900, ROUNDS = 3, AIM_MS = 800, LAND_MS = 2200, MOST_HEADINGS = 5;
// The lines of a section, each a row of strokes. A number is the length class of one stroke.
const LINES = [[[3, 5, 2, 4, 3, 5], [4, 2, 5, 3]], [[5, 3, 4, 2, 5], [2, 4, 3]], [[2, 5, 3, 4, 2, 4], [5, 3, 2, 4, 1]]];

/** The headings a type asks for: its "##" lines, after "Expected Output Format" when it has that part. One heading when unknown. */
export const outline = (type) => {
  const found = [...String(type?.instructions ?? '').matchAll(/^##[ \t]+(.+?)[ \t#]*$/gm)].map((m) => m[1].replace(/\*/g, ''));
  const format = found.findLastIndex((h) => /output format/i.test(h));
  const headings = found.slice(format + 1).filter((h) => !/^(\[.*\]|instructions)$/i.test(h));
  return headings.length ? headings : [type?.name || 'Your text'];
};

const node = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? '' });
const perch = (className) => { const p = node('span', className); p.dataset.perch = ''; p.setAttribute('aria-hidden', 'true'); return p; };

/** Is the whole element in the window: under the header, above the bar of a phone and inside what scrolls around it? */
const seen = (el) => {
  const r = el.getBoundingClientRect();
  let top = document.querySelector('header.top')?.getBoundingClientRect().bottom ?? 0, bottom = innerHeight;
  const bar = document.querySelector('.rec-bar');
  if (bar?.offsetHeight && getComputedStyle(bar).position === 'fixed') bottom = Math.min(bottom, bar.getBoundingClientRect().top);
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (getComputedStyle(p).overflowY === 'visible') continue;
    const c = p.getBoundingClientRect();
    top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
  }
  return r.top >= top && r.bottom <= bottom;
};

/** onPen(spot): where she belongs while the picture moves; null gives her back to the stage. */
export const writing = (ctx, onPen = () => {}) => {
  const el = html('<div class="coming" data-mood="think" hidden></div>');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let shown = '', run = 0, timer, raf = 0, slip = null, types;

  const stop = () => {
    run++;
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    slip?.remove();
    slip = null;
    onPen(null);
  };
  const later = (fn, ms) => { timer = setTimeout(fn, ms); };

  // Her place at the end of a stroke, where nothing is written yet.
  const penAt = (pen, stroke) => {
    if (!pen.isConnected) el.append(pen);
    // Offsets leave the transform out: a stroke that was just written is still growing.
    pen.style.left = `${Math.min(stroke.offsetLeft + stroke.offsetWidth + 2, el.clientWidth - 40)}px`;
    pen.style.top = `${stroke.offsetTop + stroke.offsetHeight - 37}px`;
    return pen;
  };

  const row = (strokes) => {
    const line = node('p', 'coming-line');
    line.append(...strokes.map((n) => node('i', `w w${n}`)));
    return line;
  };

  const page = (headings) => {
    const box = node('div', 'coming-page');
    box.setAttribute('aria-hidden', 'true');
    box.append(...headings.slice(0, MOST_HEADINGS).map((heading, i) => {
      const part = node('div', 'coming-part');
      part.append(node('p', 'coming-head', heading), ...LINES[i % LINES.length].map(row));
      return part;
    }));
    return box;
  };

  // One stroke after the other. Under the fold she stays on the stage.
  const write = (box, round) => {
    const strokes = [...box.querySelectorAll('.w')];
    const pens = new Map([...box.children].map((part) => [part, perch('pen-seat')]));
    for (const w of strokes) w.classList.remove('in');
    const next = (i) => {
      const w = strokes[i];
      if (!w) {
        if (round < ROUNDS) return later(() => write(box, round + 1), PAUSE_MS);
        onPen(null); // it rests
        return;
      }
      w.classList.add('in');
      const pen = penAt(pens.get(w.closest('.coming-part')), w);
      onPen(seen(w) ? pen : null);
      later(() => next(i + 1), WORD_MS);
    };
    el.querySelectorAll('.pen-seat').forEach((p) => p.remove());
    next(0);
  };

  // The slip with the answer goes with her until she is at the line.
  const carry = (text, pen, done) => {
    const mine = run;
    light.then(({ state }) => {
      if (mine !== run) return;
      slip = node('span', 'carried', text);
      slip.setAttribute('aria-hidden', 'true');
      document.body.append(slip);
      const from = performance.now();
      const follow = () => {
        const s = state(), r = pen.getBoundingClientRect(), t = performance.now() - from;
        const landed = t > 250 && Math.hypot(r.left + r.width / 2 - s.x, r.bottom - 12 - s.y) < 24;
        if (!s.shown || landed || t > LAND_MS) { slip.remove(); slip = null; return done(); }
        slip.style.transform = `translate(${s.x}px, ${s.y + 13}px) translate(-50%, 0)`;
        raf = requestAnimationFrame(follow);
      };
      follow();
    });
  };

  // Each answer goes to a line of its own that is on the screen, from the last one up.
  const deliver = (box, items) => {
    // A short outline has fewer lines than there can be answers.
    for (let i = box.querySelectorAll('.coming-line').length; i < items.length; i++) box.children[i % box.children.length].append(row(LINES[i % LINES.length][0]));
    const lines = [...box.querySelectorAll('.coming-line')];
    for (const w of box.querySelectorAll('.w')) w.classList.add('in');
    const used = new Set();
    const target = () => {
      const free = lines.filter((l) => !used.has(l));
      const line = free.findLast(seen) ?? free.at(-1);
      used.add(line);
      return line;
    };
    const put = (item, line, lit) => {
      item.li.classList.add('taken');
      line.append(node('span', lit ? 'answer-in lit' : 'answer-in', item.text));
    };
    if (still.matches) return items.forEach((item) => put(item, target()));
    const go = (i) => {
      const item = items[i];
      if (!item) {
        light.then(({ act }) => act('nod'));
        return later(() => onPen(null), PAUSE_MS);
      }
      onPen(item.spot);
      later(() => {
        const line = target();
        const pen = penAt(perch('pen-seat'), [...line.querySelectorAll('.w')].at(-1));
        item.li.classList.add('taken');
        onPen(pen);
        carry(item.text, pen, () => { put(item, line, true); later(() => go(i + 1), 260); });
      }, AIM_MS);
    };
    go(0);
  };

  const draw = (headings, answers) => {
    const box = page(headings);
    if (!answers.length) {
      el.replaceChildren(box);
      if (still.matches) for (const w of box.querySelectorAll('.w')) w.classList.add('in');
      else write(box, 1);
      return;
    }
    const slips = node('div', 'slips'), list = node('ul', '');
    const items = answers.map((text) => {
      const li = node('li', ''), spot = perch('slip-seat');
      li.append(spot, node('span', 'slip', text));
      return { li, spot, text };
    });
    list.append(...items.map((i) => i.li));
    slips.append(node('h2', '', answers.length === 1 ? 'Your answer goes in' : 'Your answers go in'), list);
    el.replaceChildren(slips, box);
    deliver(box, items);
  };

  /** answers: what the owner gave before the final version; only Finalizing shows them. */
  const update = (r, answers = []) => {
    const on = r.state === 'Writing' || r.state === 'Finalizing';
    const given = r.state === 'Finalizing' ? answers : [];
    const key = on ? JSON.stringify([r.state, r.typeId ?? null, given]) : '';
    if (key === shown) return; // a poll never starts the picture again
    shown = key;
    stop();
    el.hidden = !on;
    el.replaceChildren();
    if (!on) return;
    const mine = run;
    const unknown = { name: r.typeName };
    if (!r.typeId) return draw(outline(unknown), given);
    // A failed request is not kept: the next picture asks again.
    types ??= ctx.get('/api/types').then((res) => (res.ok ? res.json() : Promise.reject(res))).catch(() => { types = undefined; return []; });
    types.then((all) => { if (mine === run) draw(outline(all.find((t) => t.id === r.typeId) ?? unknown), given); });
  };

  const destroy = () => {
    shown = '';
    stop();
  };
  return { el, update, destroy };
};
