import { guard } from '/lib/session.js';
import { topTitle } from '/lib/top-title.js';
if (await guard()) {
  import('/lib/upload-bar.js').then((m) => m.startUploadBar());
  await import('/lib/add-run.js'); // it draws the sheet and its h1
  topTitle(document.querySelector('#sheet h1'), document.querySelector('.top-title'));
}
