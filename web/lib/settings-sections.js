// The sections of Settings: their address, their title, their icon, what builds them and what the phone list says about them.
import { speechCard, claudeCard } from './settings-connections.js';
import { oneDriveCard } from './settings-onedrive.js';
import { modelCard, CHOICES } from './settings-model-card.js';
import { peopleCard, tagsCard } from './settings-labels.js';
import { typesCard } from './settings-types.js';
import { exportCard, importCard } from './settings-data.js';
import { usersCards, startUsersPage } from './users-page.js';
import { versionCard } from './settings-version.js';
import { expiresSoon } from './claude-expiry.js';
import { h } from './settings-dom.js';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const NO_ANSWER = 'Could not load';
const testing = (c) => ['pending', 'running'].includes(c.test?.status);

// data.speech and data.claude: the answer of the API, false when not set, null when it did not load.
// data.onedrive is a choice: only a connection that broke needs you.
const needs = (data) => [
  (data.speech === false || data.speech?.test?.status === 'failed') && 'Azure Speech',
  (data.claude === false || data.claude?.test?.status === 'failed' || (data.claude && expiresSoon(data.claude.expiresAbout))) && 'Claude',
  data.onedrive?.trouble && 'OneDrive',
].filter(Boolean);

// `value` is the line of the phone list, `alert` the mark on the row (nothing: no mark), `reads` what both need.
// `build` gives the parts of the section; `start` runs when they are on the page.
export const SECTIONS = [
  { id: 'connections', title: 'Connections', icon: 'key', reads: ['speech', 'claude', 'onedrive'], build: () => [speechCard(), claudeCard(), oneDriveCard()],
    value: (data) => {
      const bad = needs(data);
      if (bad.length) return `${bad.join(', ').replace(/, ([^,]*)$/, ' and $1')} ${bad.length > 1 ? 'need' : 'needs'} you`;
      const both = [data.speech, data.claude];
      if (!both.every(Boolean)) return NO_ANSWER;
      if (both.every((c) => c.test?.status === 'passed')) return 'Both work';
      return both.some(testing) ? 'Testing…' : 'Both set, not tested';
    },
    alert: (data) => (needs(data).length ? '!' : '') },
  { id: 'care', title: 'How carefully I work', icon: 'settings', reads: ['steps'], build: () => [modelCard()],
    value: ({ steps }) => {
      const step = steps?.find((s) => s.step === 'output');
      return step ? `Write it up: ${CHOICES.find(([m]) => m === step.model)?.[1].toLowerCase() ?? step.model}` : NO_ANSWER;
    } },
  { id: 'types', title: 'What I write', icon: 'page', reads: ['types'], build: () => [typesCard()],
    value: ({ types }) => (types ? types.map((t) => t.name).join(', ') || 'No types yet' : NO_ANSWER) },
  { id: 'people', title: 'People', icon: 'users', reads: ['attendees'], build: () => [peopleCard()],
    value: ({ attendees }) => (attendees ? count(attendees.length, 'name') : NO_ANSWER) },
  { id: 'tags', title: 'Tags', icon: 'tag', reads: ['tags'], build: () => [tagsCard()],
    value: ({ tags }) => (tags ? count(tags.length, 'tag') : NO_ANSWER) },
  { id: 'data', title: 'Export and import', icon: 'download', reads: [], build: () => {
      const exported = exportCard();
      return [exported, importCard(exported.recount)];
    }, value: () => 'Everything in one file' },
  { id: 'users', title: 'Users', icon: 'profile', admin: true, reads: ['users', 'requests'], build: () => [h('div', { id: 'users', hidden: true }, usersCards())], start: () => startUsersPage(),
    value: ({ users, requests }) => {
      if (!users) return NO_ANSWER;
      const people = count(users.filter((u) => u.status === 'active').length, 'person', 'people');
      return requests?.length ? `${people}, ${requests.length} ${requests.length === 1 ? 'asks' : 'ask'} for access` : people;
    },
    alert: ({ requests }) => (requests?.length ? String(requests.length) : '') },
  { id: 'version', title: 'Version', icon: 'download', admin: true, reads: ['update'], build: () => [versionCard()],
    value: ({ update }) => {
      if (!update) return NO_ANSWER;
      const runs = update.current ? `Tatl ${update.current}` : 'No release number';
      return update.available ? `${runs}, ${update.latest} is ready` : runs;
    },
    alert: ({ update }) => (update?.available ? '!' : '') },
];

export const sectionsFor = (admin) => SECTIONS.filter((s) => admin || !s.admin);

/** The section of an address. No hash on a phone is the list (null); an unknown hash gives the first section. */
export function sectionOf(hash, { admin = false, phone = false } = {}) {
  const id = hash.replace(/^#/, '').split('/')[0];
  if (!id && phone) return null;
  const shown = sectionsFor(admin);
  return (shown.find((s) => s.id === id) ?? shown[0]).id;
}
