import { guard } from '/lib/session.js';
import { topTitle } from '/lib/top-title.js';
if (await guard()) {
  import('/lib/upload-bar.js').then((m) => m.startUploadBar());
  topTitle(document.querySelector('h1'), document.querySelector('.top-title'));
  (await import('/lib/users-page.js')).startUsersPage();
}
