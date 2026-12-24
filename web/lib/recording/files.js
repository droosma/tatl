// Take it with you: make the web page, and the downloads.
import { viewModel, fileLinks, htmlOutputView } from '/lib/status.js';
import { html } from '/lib/recording/dom.js';

const DOWNLOAD = (id, text) => `<li><a id="${id}" hidden><span class="glyph g-download" aria-hidden="true"></span>${text}</a></li>`;
const MARKUP = `<section id="files" class="side-block" hidden>
  <h2 id="filesHeading">Take it with you</h2>
  <ul class="files">
    <li><button id="makeHtml" class="link" type="button" hidden></button></li>
    ${DOWNLOAD('downloadHtml', 'Web page')}
    ${DOWNLOAD('downloadOutput', 'Markdown')}
    ${DOWNLOAD('downloadNamed', 'Transcript with names')}
    ${DOWNLOAD('downloadCorrected', 'Transcript, corrected')}
    ${DOWNLOAD('download', 'Transcript, as I heard it')}
  </ul>
</section>`;

export const files = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  let htmlHidden = false; // 409: the recording has no output to make a page from

  const update = (r) => {
    const vm = viewModel(r);
    el.hidden = !(vm.showRawDownload || vm.showCorrectedDownload || vm.showOutput);
    const links = fileLinks(r);
    for (const id of ['downloadOutput', 'downloadNamed', 'downloadCorrected', 'download']) {
      const l = links.find((x) => x.id === id);
      $(id).hidden = !l;
      if (l) { $(id).href = `${ctx.url()}/artifacts/${l.href}`; }
    }
    const page = htmlOutputView(r);
    $('makeHtml').hidden = !['make', 'remake', 'wait'].includes(page.action) || htmlHidden;
    $('makeHtml').textContent = page.label;
    $('makeHtml').disabled = page.action === 'wait';
    $('downloadHtml').hidden = page.action !== 'download';
    $('downloadHtml').href = `${ctx.url()}/artifacts/output.html`;
  };

  $('makeHtml').addEventListener('click', async () => {
    $('makeHtml').disabled = true;
    const res = await ctx.fetch(ctx.url() + '/output-html', { method: 'POST' });
    if (res.status === 409) { // no page can be made: the button and its notice go, also after a later poll
      htmlHidden = ctx.pageRefused = true;
      $('makeHtml').hidden = ctx.$('htmlReason').hidden = true;
      return;
    }
    if (res.ok) await ctx.poll(); // 202: the view says pending; 200: ready
    else { $('makeHtml').disabled = false; const note = ctx.$('htmlReason'); note.hidden = false; note.dataset.mood = 'trouble'; note.firstElementChild.textContent = 'The HTML page was not requested.'; ctx.$('htmlAgain').textContent = 'Try again'; }
  }, { signal });
  return { el, update, destroy() {} };
};
