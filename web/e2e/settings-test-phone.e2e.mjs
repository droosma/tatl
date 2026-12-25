// Run: node web/e2e/settings-test-phone.e2e.mjs. Settings at 390 px: the test of a saved connection.
import { testConnections } from './settings-open.mjs';

for (const scheme of ['light', 'dark']) testConnections(390, scheme);
