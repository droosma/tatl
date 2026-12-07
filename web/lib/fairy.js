const POSES = ['idle', 'listen', 'scribble', 'scroll', 'wave', 'loop', 'trail'];

/** Clones #fairy-tpl into host. setPose shows one pose group; an unknown pose shows idle. */
export function mountFairy(host, { size = 64, pose = 'idle' } = {}) {
  const el = host.ownerDocument.getElementById('fairy-tpl').content.firstElementChild.cloneNode(true);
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
