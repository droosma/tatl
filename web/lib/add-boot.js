import { guard } from '/lib/session.js';
import { topTitle } from '/lib/top-title.js';
import { backdrop, groundLoaded } from '/lib/backdrop.js';
import '/lib/light-boot.js';
backdrop();
if (await guard()) {
  import('/lib/upload-bar.js').then((m) => m.startUploadBar());
  await import('/lib/add-run.js'); // it draws the sheet and its h1
  topTitle(document.querySelector('#sheet h1'), document.querySelector('.top-title'));
  groundLoaded();
}
