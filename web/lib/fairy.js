const POSES = ['idle', 'listen', 'scribble', 'scroll', 'wave', 'loop', 'trail'];

/** Clones #fairy-tpl into host. The page document finds it: host may sit in an inert template fragment. */
export function mountFairy(host, { size = 64, pose = 'idle' } = {}) {
  const el = document.getElementById('fairy-tpl').content.firstElementChild.cloneNode(true);
  el.setAttribute('width', size);
  el.setAttribute('height', size);
  const groups = [...el.querySelectorAll('[data-pose]')];
  const setPose = (name) => {
    const shown = POSES.includes(name) ? name : 'idle';
    for (const g of groups) g.classList.toggle('on', g.dataset.pose === shown);
  };
  setPose(pose);
  host.replaceChildren(el);
  return { el, setPose, wings: { up: el.querySelector('.wing-up'), down: el.querySelector('.wing-down') } };
}

const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const SPARKS = 8;

/** Appends a ring of sparks to host. Each one flies out along its --a angle; the caller removes them. */
export function burst(host) {
  const sparks = Array.from({ length: SPARKS }, (_, i) => {
    const s = Object.assign(document.createElement('span'), { className: 'spark' });
    s.style.setProperty('--a', `${(360 / SPARKS) * i}deg`);
    return s;
  });
  host.append(...sparks);
  return sparks;
}

/**
 * One-shot celebration. 'caught': el is an add card with data-file; a chip flies to its fairy, sparks burst, the edge glows.
 * 'saved': el is the button; a tiny fairy crosses it, then it reads "Saved". The class goes on animationend of the el's own
 * keyframes (celebrate-<kind>). Reduced motion: no class, the end state shows at once.
 */
export function celebrate(kind, el) {
  const extras = [];
  if (kind === 'saved') {
    el.dataset.label ??= el.textContent;
    el.textContent = '\u2713 Saved';
    setTimeout(() => { el.textContent = el.dataset.label; delete el.dataset.label; }, 2500);
  } else {
    el.dataset.caught = '';
  }
  if (reduced()) return;
  if (kind === 'caught') {
    const host = el.querySelector('.fairy-host');
    const chip = Object.assign(document.createElement('span'), { className: 'chip-fly', textContent: el.dataset.file ?? '' });
    extras.push(chip, ...burst(host));
    el.append(chip);
  }
  const name = `celebrate-${kind}`;
  const done = (e) => {
    if (e.animationName !== name) return;
    el.removeEventListener('animationend', done);
    el.classList.remove(name);
    for (const x of extras) x.remove();
  };
  el.addEventListener('animationend', done);
  el.classList.add(name);
}
