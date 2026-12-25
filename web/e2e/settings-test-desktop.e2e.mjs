// Run: node web/e2e/settings-test-desktop.e2e.mjs. Settings at 1440 px: the test of a saved connection.
import { testConnections } from './settings-open.mjs';

for (const scheme of ['light', 'dark']) testConnections(1440, scheme);
