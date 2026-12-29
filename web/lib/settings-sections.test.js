import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, sectionsFor, sectionOf } from './settings-sections.js';

const value = (id, data) => SECTIONS.find((s) => s.id === id).value(data);
const later = new Date(Date.now() + 60 * 864e5).toISOString();

test('an unknown hash gives the first section', () => {
  assert.equal(sectionOf('#nothing', { admin: true }), 'connections');
  assert.equal(sectionOf('#nothing', { phone: true }), 'connections');
  assert.equal(sectionOf('#types'), 'types');
  assert.equal(sectionOf('#types/t1', { phone: true }), 'types');
});

test('no hash is the list on a phone and the first section on a wide screen', () => {
  assert.equal(sectionOf('', { phone: true }), null);
  assert.equal(sectionOf(''), 'connections');
});

test('Users and Version are only there for an admin', () => {
  assert.deepEqual(sectionsFor(false).map((s) => s.id), ['connections', 'care', 'types', 'people', 'tags', 'data']);
  assert.deepEqual(sectionsFor(true).map((s) => s.id), ['connections', 'care', 'types', 'people', 'tags', 'data', 'users', 'version']);
  assert.equal(sectionOf('#users', { admin: false }), 'connections');
  assert.equal(sectionOf('#users', { admin: true }), 'users');
  assert.equal(sectionOf('#version', { admin: false }), 'connections');
  assert.equal(sectionOf('#version', { admin: true }), 'version');
});

test('a row of the list says the present value', () => {
  const both = (speech, claude) => value('connections', { speech: { test: speech }, claude: { expiresAbout: later, test: claude } });
  assert.equal(both({ status: 'passed' }, { status: 'passed' }), 'Both work');
  assert.equal(both(null, { status: 'passed' }), 'Both set, not tested');
  assert.equal(both({ status: 'pending' }, { status: 'passed' }), 'Testing…');
  assert.equal(both(null, { status: 'running' }), 'Testing…');
  assert.equal(value('connections', { speech: false, claude: { expiresAbout: later } }), 'Azure Speech needs you');
  assert.equal(value('connections', { speech: { test: { status: 'failed' } }, claude: false }), 'Azure Speech and Claude need you');
  assert.equal(value('connections', { speech: null, claude: null }), 'Could not load');
  assert.equal(value('care', { steps: [{ step: 'output', model: 'opus' }] }), 'Write it up: thorough');
  assert.equal(value('care', { steps: [{ step: 'output', model: 'my-own-model' }] }), 'Write it up: my-own-model');
  assert.equal(value('types', { types: [{ name: 'Meeting' }, { name: 'Interview' }] }), 'Meeting, Interview');
  assert.equal(value('types', { types: [] }), 'No types yet');
  assert.equal(value('people', { attendees: [{}] }), '1 name');
  assert.equal(value('tags', { tags: [{}, {}] }), '2 tags');
  assert.equal(value('users', { users: [{ status: 'active' }, { status: 'blocked' }], requests: [{}] }), '1 person, 1 asks for access');
});

test('OneDrive is a choice: only a broken connection needs you', () => {
  const alert = (data) => SECTIONS.find((s) => s.id === 'connections').alert(data);
  const ok = { speech: { test: { status: 'passed' } }, claude: { expiresAbout: later, test: { status: 'passed' } } };
  for (const onedrive of [false, null, undefined, { available: false, trouble: null }, { connected: false, trouble: null }, { connected: true, trouble: null }]) {
    assert.equal(value('connections', { ...ok, onedrive }), 'Both work');
    assert.equal(alert({ ...ok, onedrive }), '');
  }
  const broken = { connected: true, trouble: 'signed-out' };
  assert.equal(value('connections', { ...ok, onedrive: broken }), 'OneDrive needs you');
  assert.equal(alert({ ...ok, onedrive: broken }), '!');
  assert.equal(value('connections', { speech: false, claude: false, onedrive: broken }), 'Azure Speech, Claude and OneDrive need you');
});

test('the row of Version says the release, and has a mark only when a newer one is there', () => {
  const section = SECTIONS.find((s) => s.id === 'version');
  assert.deepEqual([section.icon, section.admin, section.reads], ['download', true, ['update']]);
  const row = (update) => [section.value({ update }), section.alert({ update })];
  assert.deepEqual(row({ current: '0.5.0', latest: '0.5.0', available: false }), ['Tatl 0.5.0', '']);
  assert.deepEqual(row({ current: '0.5.0', latest: '0.6.0', available: true }), ['Tatl 0.5.0, 0.6.0 is ready', '!']);
  assert.deepEqual(row({ current: null, latest: null, available: false }), ['No release number', '']);
  assert.deepEqual(row(null), ['Could not load', '']);
  assert.deepEqual(row(false), ['Could not load', '']);
});
