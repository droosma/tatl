import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveDetails, keepDetails, dropSent, withKept, pendingJoin, confirmJoin } from './recording-save.js';

const save = async (state, { after = state, status = 200, confirmFails = false } = {}) => {
  const calls = [];
  const result = await saveDetails({
    state,
    payload: { title: 'T' },
    patch: async () => { calls.push('PATCH'); return { ok: status === 200, status, json: async () => ({ state: after }) }; },
    confirm: async () => { calls.push('confirm'); if (confirmFails) throw new Error('500'); },
  });
  return { calls, start: result.start };
};

for (const state of ['Uploaded', 'Queued', 'Converting', 'AwaitingDetails']) {
  test(`Save in ${state} sends PATCH, then confirm`, async () => {
    assert.deepEqual(await save(state), { calls: ['PATCH', 'confirm'], start: 'ok' });
  });
}

// A Done recording can go to Queued by the save itself (who is who): that is not a start.
for (const [state, after] of [['Done', 'Done'], ['Done', 'Queued'], ['AwaitingType', 'AwaitingType'], ['AwaitingType', 'Queued'], ['Transcribing', 'Transcribing'], ['Converting', 'Transcribing']]) {
  test(`Save in ${state} that answers ${after} does not confirm`, async () => {
    assert.deepEqual(await save(state, { after }), { calls: ['PATCH'], start: null });
  });
}

test('a refused PATCH sends no confirm', async () => {
  assert.deepEqual(await save('AwaitingDetails', { status: 400 }), { calls: ['PATCH'], start: null });
});

test('a failed confirm is reported', async () => {
  assert.equal((await save('AwaitingDetails', { confirmFails: true })).start, 'failed');
});

const store = (records) => ({
  all: async () => Object.entries(records).map(([localId, r]) => ({ localId, ...r })),
  get: async (id) => records[id],
  setMetadata: async (id, metadata) => { records[id] = { ...records[id], metadata }; },
});

test('Save while the file uploads merges the values and confirms', async () => {
  const records = { A: { metadata: { title: 'Sheet', typeId: 't1', confirmed: true } } };
  await keepDetails('A', { attendees: ['Ann'], clearTypeId: true, clearRecordedAt: true }, store(records));
  assert.deepEqual(records.A.metadata, { title: 'Sheet', typeId: 't1', attendees: ['Ann'], confirmed: true });
});

test('a chosen type replaces a stored "no type"', async () => {
  const records = { A: { metadata: { clearTypeId: true } } };
  await keepDetails('A', { typeId: 't2' }, store(records));
  assert.deepEqual(records.A.metadata, { typeId: 't2', confirmed: true });
});

for (const opened of ['L', 'P']) {
  test(`Save of a joined recording keeps the order on the lead (opened ${opened})`, async () => {
    const records = { L: { join: { lead: 'L', part: 1 }, metadata: { order: [2, 1] } }, P: { join: { lead: 'L', part: 2 }, metadata: null } };
    await keepDetails(opened, { title: 'New' }, store(records));
    assert.deepEqual(records.L.metadata, { order: [2, 1], title: 'New', confirmed: true });
    assert.equal(records.P.metadata, null);
  });
}

test('a second Save during the upload clears what the first one kept', async () => {
  const records = { A: {} };
  const first = { typeId: 't1', recordedAt: '2026-12-01T10:00:00.000Z', title: 'T', attendees: ['Ann'], clearTypeId: false, clearRecordedAt: false };
  await keepDetails('A', first, store(records));
  const second = { clearTypeId: true, clearRecordedAt: true };
  await keepDetails('A', second, store(records), first);
  assert.deepEqual(records.A.metadata, { clearTypeId: true, clearRecordedAt: true, confirmed: true });
  await keepDetails('A', second, store(records), second);
  assert.deepEqual(records.A.metadata, { clearTypeId: true, clearRecordedAt: true, confirmed: true });
  await keepDetails('A', first, store(records), second);
  assert.deepEqual(records.A.metadata, { typeId: 't1', recordedAt: first.recordedAt, title: 'T', attendees: ['Ann'], confirmed: true });
});

for (const [name, metadata, start, left] of [
  ['drops the kept values', { title: 'Old', confirmed: true }, 'ok', null],
  ['keeps only the confirm when the start failed', { title: 'Old', confirmed: true }, 'failed', { confirmed: true }],
  ['keeps a join order and its confirm', { title: 'Old', order: [2, 1], confirmed: true }, 'ok', { order: [2, 1], confirmed: true }],
]) {
  test(`a Save that the server took ${name}`, async () => {
    const records = { A: { recordingId: 'r1', metadata }, B: { recordingId: 'r2', metadata: { title: 'Other' } } };
    await dropSent('r1', start, store(records));
    assert.deepEqual(records.A.metadata, left);
    assert.deepEqual(records.B.metadata, { title: 'Other' });
  });
}

test('the kept values show over the recording', async () => {
  const records = { A: { recordingId: 'r1', metadata: { title: 'Kept', clearTypeId: true, order: [1, 2], confirmed: true } } };
  const recording = { title: 'Server', typeId: 't1', tags: ['a'] };
  assert.deepEqual(await withKept('r1', recording, store(records)), { title: 'Kept', typeId: null, tags: ['a'] });
  assert.equal(await withKept('r2', recording, store(records)), recording);
});

for (const [name, metadata, order] of [['of the add sheet', { order: [2, 1], title: 'Old', confirmed: true }, [2, 1]], ['by part number', null, [1, 2]]]) {
  test(`a join that still uploads is not confirmed early and keeps the order ${name}`, async () => {
    const records = { L: { recordingId: 'r1', join: { lead: 'L', part: 1 }, metadata }, P: { join: { lead: 'L', part: 2 } } };
    const calls = [];
    const api = Object.fromEntries(['parts', 'patch', 'confirm'].map((n) => [n, async () => { calls.push(n); }]));
    assert.equal(await confirmJoin(await pendingJoin('r1', store(records)), store(records), api), false);
    assert.deepEqual(calls, []);
    assert.deepEqual(records.L.metadata, { order, confirmed: true });

    records.P.recordingId = 'r1';
    assert.equal(await confirmJoin(await pendingJoin('r1', store(records)), store(records), api), true);
    assert.deepEqual(calls, ['parts', 'confirm']);
    assert.equal(await pendingJoin('r1', store(records)), null);
  });
}
