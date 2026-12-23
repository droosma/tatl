import { guard } from '/lib/session.js';
if (await guard()) {
  import('/lib/upload-bar.js').then((m) => m.startUploadBar());
  (await import('/lib/users-page.js')).startUsersPage();
}
