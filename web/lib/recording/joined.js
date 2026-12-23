// The join relation: the parts of a joined recording, or the joined recording of a part. A plain recording shows nothing.
import { formatWhen } from '/lib/status.js';
import { html, el as node } from '/lib/recording/dom.js';

const MARKUP = `<section id="joined" class="card" hidden>
  <h2 id="partsHeading">Parts</h2>
  <ul id="partList"></ul>
  <p id="partOf">Part of <a id="joinedLink"></a></p>
</section>`;

const page = (id) => '/recording.html?id=' + encodeURIComponent(id);

export const joined = () => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  let shown = null;

  const update = (r) => {
    const parts = r.parts ?? [];
    const key = JSON.stringify([parts, r.joinedInto]);
    if (key === shown) return; // a poll with no change keeps the focus on a link
    shown = key;
    el.hidden = !parts.length && !r.joinedInto;
    $('partsHeading').hidden = $('partList').hidden = !parts.length;
    $('partList').replaceChildren(...parts.map((p) => {
      const li = node('li');
      li.append(Object.assign(node('a', p.title), { href: page(p.id) }));
      if (p.recordedAt) li.append(node('span', formatWhen(p.recordedAt), 'meta'));
      return li;
    }));
    $('partOf').hidden = !r.joinedInto;
    if (r.joinedInto) {
      $('joinedLink').textContent = r.joinedInto.title;
      $('joinedLink').href = page(r.joinedInto.id);
    }
  };

  return { el, update, destroy() {} };
};
