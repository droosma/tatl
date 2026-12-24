import { guard } from '/lib/session.js';
import { topTitle } from '/lib/top-title.js';
import { backdrop } from '/lib/backdrop.js';
import '/lib/light-boot.js';
backdrop();
if (await guard()) {
  import('/lib/upload-bar.js').then((m) => m.startUploadBar());
  topTitle(document.querySelector('h1'), document.querySelector('.top-title'));
  const { usersCards, startUsersPage } = await import('/lib/users-page.js');
  document.getElementById('users').append(usersCards());
  startUsersPage();
}
