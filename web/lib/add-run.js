import { parseLocalIds } from '/lib/add-page.js';
import { mountSheet, listenForDrops } from '/lib/add-sheet.js';

const sheet = mountSheet(document.getElementById('sheet'), {
  ids: parseLocalIds(location.search),
  onIds: (ids) => history.replaceState(null, '', `?local=${ids.join(',')}`),
});
listenForDrops((files, refused) => sheet.addFiles(files, refused));
