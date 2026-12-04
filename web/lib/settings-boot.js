import { guard } from '/lib/session.js';
if (await guard()) await import('/lib/settings-page.js');
