// The files card: copy the output, make the HTML page, match speakers again, and the downloads.
import { viewModel, fileLinks, htmlOutputView } from '/lib/status.js';
import { html } from '/lib/recording/dom.js';

const DOWNLOAD = (id, text) => `<li><a id="${id}" hidden><span class="n" aria-hidden="true"></span><span class="glyph g-download" aria-hidden="true"></span>${text}</a></li>`;
const MARKUP = `<section id="files" class="card" hidden>
  <h2 id="filesHeading">Files</h2>
  <div class="actions"><button id="copyOutput" class="primary" type="button" hidden>Copy output</button></div>
  <p id="copyStatus" class="meta" role="status"></p>
  <div class="actions"><button id="makeHtml" type="button" hidden></button></div>
  <p id="htmlReason" class="meta" role="status" hidden></p>
  <p id="outdated" class="meta" role="status" hidden>The output is outdated. Use Write output again to refresh it.</p>
  <div class="actions"><button id="reopenSpeakers" type="button" hidden>Match speakers again</button></div>
  <p id="typeDeleted" class="meta" hidden>Type deleted, the output keeps its text.</p>
  <ul class="files">
    ${DOWNLOAD('downloadOutput', 'Download output')}
    ${DOWNLOAD('downloadHtml', 'Download HTML')}
    ${DOWNLOAD('downloadNamed', 'Download corrected transcript with names')}
    ${DOWNLOAD('downloadCorrected', 'Download corrected transcript')}
    ${DOWNLOAD('download', 'Download raw transcript')}
  </ul>
</section>`;

export const files = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  let reopenPath = '/speakers/reopen';
  let htmlHidden = false; // 409: the recording has no output to make a page from

  const update = (r) => {
    const vm = viewModel(r);
    el.hidden = !(vm.showRawDownload || vm.showCorrectedDownload || vm.showOutput || (r.state === 'Done' && r.speakersDone));
    $('filesHeading').textContent = vm.showOutput ? 'The tattle' : 'Files';
    const links = fileLinks(r);
    for (const id of ['downloadOutput', 'downloadNamed', 'downloadCorrected', 'download']) {
      const l = links.find((x) => x.id === id);
      $(id).hidden = !l;
      if (l) { $(id).href = `${ctx.url()}/artifacts/${l.href}`; $(id).querySelector('.n').textContent = l.n; }
    }
    $('reopenSpeakers').hidden = !(r.state === 'Done' && (r.speakersDone || r.speakersCanStart));
    // Never asked before: the first press starts the step. After an earlier run the text stays "Match speakers again".
    $('reopenSpeakers').textContent = r.speakersDone ? 'Match speakers again' : 'Match speakers';
    reopenPath = r.speakersDone ? '/speakers/reopen' : '/speakers/start';
    $('outdated').hidden = !(r.state === 'Done' && r.outputOutdated);
    $('copyOutput').hidden = !vm.showOutput;
    $('copyStatus').textContent = '';
    const page = htmlOutputView(r);
    $('makeHtml').hidden = !['make', 'remake', 'wait'].includes(page.action) || htmlHidden;
    $('makeHtml').textContent = page.label;
    $('makeHtml').disabled = page.action === 'wait';
    $('htmlReason').hidden = !page.reason;
    $('htmlReason').textContent = page.reason ?? '';
    $('downloadHtml').hidden = page.action !== 'download';
    $('downloadHtml').href = `${ctx.url()}/artifacts/output.html`;
    $('typeDeleted').hidden = !(r.state === 'Done' && r.typeDeleted);
  };

  $('copyOutput').addEventListener('click', async () => {
    try {
      const res = await ctx.fetch(ctx.url() + '/artifacts/output.md');
      if (!res.ok) throw new Error();
      await navigator.clipboard.writeText(await res.text());
      $('copyStatus').textContent = 'Copied.';
    } catch {
      $('copyStatus').textContent = 'Copy failed. Use the download.';
    }
  }, { signal });
  $('makeHtml').addEventListener('click', async () => {
    $('makeHtml').disabled = true;
    const res = await ctx.fetch(ctx.url() + '/output-html', { method: 'POST' });
    if (res.status === 409) { htmlHidden = true; $('makeHtml').hidden = true; return; }
    if (res.ok) await ctx.poll(); // 202: the view says pending; 200: ready
    else { $('makeHtml').disabled = false; $('htmlReason').hidden = false; $('htmlReason').textContent = 'The HTML page was not requested. Try again.'; }
  }, { signal });
  $('reopenSpeakers').addEventListener('click', async () => {
    $('reopenSpeakers').disabled = true;
    try {
      const res = await ctx.fetch(ctx.url() + reopenPath, { method: 'POST' });
      ctx.toast(res.ok ? '' : `${$('reopenSpeakers').textContent} failed.`);
      if (res.ok) await ctx.poll();
    } finally {
      $('reopenSpeakers').disabled = false;
    }
  }, { signal });
  return { el, update, destroy() {} };
};
