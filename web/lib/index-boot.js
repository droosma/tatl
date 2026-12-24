import { sync } from '/lib/sync-boot.js';
import { backdrop } from '/lib/backdrop.js';
import '/lib/light-boot.js';
backdrop();
// An upload that ends here adds a recording, and no state message comes for it until the worker runs.
sync().then(() => dispatchEvent(new Event('tatl-uploaded')));
import('/lib/upload-bar.js').then((m) => m.startUploadBar());
