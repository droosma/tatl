// Every screen, one line each. A screen file that does not exist yet gives a quiet placeholder; nothing throws.
// name: the route (#/name). label: in the demo picker. rec: the recording it opens when the address has no id. scene: a state of the whole product. depth: 0 list, 1 a page, 2 a page in a page (decides the direction of the move).
const s = (area, name, label, load, x = {}) => ({ area, name, label, load, depth: 1, ...x });

export const SCREENS = [
  /* ---------- area "list": css/list.css, js/list.js, js/profile.js ---------- */
  s('Recordings', 'home', 'Recordings', () => import('./home.js'), { depth: 0 }),
  s('Recordings', 'empty', 'No recordings yet', () => import('./empty.js'), { depth: 0, scene: 'empty' }),
  s('Recordings', 'filters', 'Filters open', () => import('./filters.js'), { depth: 0 }),
  s('Recordings', 'bulk', 'Several selected', () => import('./bulk.js'), { depth: 0 }),
  s('Recordings', 'menu', 'Profile menu open', () => import('./menu.js'), { depth: 0 }),
  s('Recordings', 'quiet', 'The last one answered', () => import('./quiet.js'), { depth: 0 }),

  /* ---------- area "reading": css/reading.css, js/reading.js ---------- */
  s('Reading', 'read', 'What was said', () => import('./read.js'), { rec: 'done' }),
  s('Reading', 'words', 'Word for word', () => import('./words.js'), { rec: 'done' }),
  s('Reading', 'details', 'Details', () => import('./details.js'), { rec: 'done' }),
  s('Reading', 'edit', 'Edit the text', () => import('./edit.js'), { rec: 'done', depth: 2 }),
  s('Reading', 'conflict', 'Edit: the text changed', () => import('./conflict.js'), { rec: 'done', depth: 2 }),

  /* ---------- area "work": css/work.css ---------- */
  s('At work', 'add', 'Add recordings', () => import('./add.js')),
  s('At work', 'progress', 'Listening', () => import('./progress.js'), { rec: 'work' }),
  s('At work', 'write', 'Writing', () => import('./write.js'), { rec: 'write' }),
  s('At work', 'who', 'Who is who', () => import('./who.js'), { rec: 'who' }),
  s('At work', 'questions', 'Questions', () => import('./questions.js'), { rec: 'ask' }),
  s('At work', 'type', 'Choose a type', () => import('./type.js'), { rec: 'type' }),
  s('At work', 'failed', 'Failed', () => import('./failed.js'), { rec: 'fail' }),
  s('At work', 'quota', 'Paused', () => import('./quota.js'), { rec: 'quota' }),
  s('At work', 'notoken', 'No Claude token', () => import('./notoken.js'), { rec: 'quota', scene: 'notoken' }),

  /* ---------- area "account": css/account.css ---------- */
  s('Account', 'settings', 'Settings', () => import('./settings.js')),
  s('Account', 'types', 'What I write', () => import('./types.js'), { depth: 2 }),
  s('Account', 'users', 'Users', () => import('./users.js')),
  s('Account', 'signin', 'Sign in', () => import('./signin.js'), { depth: 0 }),
  s('Account', 'noaccess', 'No access', () => import('./noaccess.js'), { depth: 0 }),
  s('Account', 'loading', 'Loading', () => import('./loading.js')),

  /* ---------- the kit itself ---------- */
  s('Kit', 'kit', 'All components', () => import('./kit.js')),
];
export const screen = (name) => SCREENS.find((x) => x.name === name);
/** Loads a screen: { mod } or { missing: true } or { error }. */
export async function load(name) {
  const s = screen(name); if (!s) return { missing: true };
  try { return { mod: (await s.load()).default }; } catch (e) { return /fetch|import|load/i.test(e.message) && !(e instanceof SyntaxError) ? { missing: true, error: e } : { error: e }; }
}
