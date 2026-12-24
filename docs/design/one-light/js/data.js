// Sample data and the one mutable store. Actions change it here, so they have effect on every screen. No DOM in this file.
// "Now" is fixed: Wednesday 23 December 2026, 14:20. Everything that shows a time asks `now()`.
export const NOW = new Date(2026, 11, 23, 14, 20);
export const now = () => NOW;
const at = (day, h, m = 0) => new Date(2026, 11, day, h, m).toISOString();

/* ================= states =================
   mood: her light and the marker. shape: what the marker shows. word: the state in one word. line: the second line of a list row. voice: what she says. step: 0 to 4 in STEPS. */
export const STEPS = ['Listen', 'Write it down', 'Correct', 'Who is who', 'Write it up'];
export const STATES = {
  Uploading:        { mood: 'listen', shape: 'bars', word: 'Uploading', line: 'Carrying it over', voice: 'Carrying it over.', step: 0, screen: 'progress' },
  Queued:           { mood: 'listen', shape: 'bars', word: 'In line', line: 'In line', voice: 'In line. I start in a moment.', step: 0, screen: 'progress' },
  Converting:       { mood: 'listen', shape: 'bars', word: 'Listening', line: 'Unwrapping the audio', voice: 'Unwrapping the audio.', step: 0, screen: 'progress' },
  Transcribing:     { mood: 'listen', shape: 'bars', word: 'Listening', line: 'Listening to every word', voice: 'Shh. I am listening to every word.', step: 0, screen: 'progress' },
  Correcting:       { mood: 'think', shape: 'pen', word: 'Correcting', line: 'Fixing the names', voice: 'Fixing the names the machine got wrong.', step: 2, screen: 'write' },
  AwaitingSpeakers: { mood: 'ask', shape: 'people', word: 'Needs you', line: 'Tell me who is who', voice: 'Who is who? Tell me the names.', step: 3, screen: 'who', needs: true },
  AwaitingAnswers:  { mood: 'ask', shape: 'question', word: 'Needs you', line: 'I have 3 questions', voice: 'Psst. I could not work these out alone.', step: 4, screen: 'questions', needs: true },
  AwaitingType:     { mood: 'ask', shape: 'page', word: 'Needs you', line: 'Choose a type', voice: 'Hey, listen!', step: 4, screen: 'type', needs: true },
  AwaitingDetails:  { mood: 'ask', shape: 'edit', word: 'Needs you', line: 'Save the details', voice: 'I am waiting for you to save the details.', step: 0, screen: 'details', needs: true },
  Writing:          { mood: 'think', shape: 'pen', word: 'Writing', line: 'Writing it up', voice: 'Turning the transcript into your text.', step: 4, screen: 'write' },
  Finalizing:       { mood: 'think', shape: 'pen', word: 'Writing', line: 'Writing it up', voice: 'Thanks. Writing the final tattle.', step: 4, screen: 'write' },
  Done:             { mood: 'done', shape: 'check', word: 'Done', line: null, voice: 'All told.', step: 4, screen: 'read' },
  Failed:           { mood: 'trouble', shape: 'mark', word: 'Failed', line: 'Speech key rejected', voice: 'That did not go well.', step: null, screen: 'failed' },
  BlockedAuth:      { mood: 'sleep', shape: 'key', word: 'Needs a token', line: 'Needs a Claude token', voice: 'I lost my voice.', step: null, screen: 'notoken', needs: true },
  BlockedQuota:     { mood: 'sleep', shape: 'moon', word: 'Paused', line: 'Paused, I try again soon', voice: 'Out of breath. I try again in about an hour.', step: null, screen: 'quota' }, // not "needs you": there is nothing to do
};
export const info = (rec) => STATES[rec?.state] ?? STATES.Done;

/* ================= recordings ================= */
const rec = (id, title, state, recordedAt, x = {}) => ({ id, title, state, recordedAt, people: ['Mara', 'Bram', 'Noor'], tags: ['weekly'], minutes: 45, language: 'Dutch', typeId: 'T1', fileName: `${id}.m4a`, size: 42e6, processedAt: null, edited: false, webPage: 'none', output: 'weekly', ...x });
const RECORDINGS = () => [
  rec('ask', 'Release planning Q1', 'AwaitingAnswers', at(23, 14, 10), { minutes: 52, output: 'release' }),
  rec('who', 'Intake with Hendriks', 'AwaitingSpeakers', at(23, 12), { tags: ['client'], people: ['Mara', 'Hendriks'], minutes: 38 }),
  rec('type', 'Walk with Noor', 'AwaitingType', at(23, 11, 20), { typeId: null, people: ['Mara', 'Noor'], tags: [], minutes: 24 }),
  rec('work', 'Architecture review', 'Transcribing', at(23, 10, 30), { tags: ['tech'], minutes: 64 }),
  rec('write', 'Budget 2027', 'Writing', at(23, 9, 45), { tags: ['finance'], people: ['Mara', 'Bram'], minutes: 41 }),
  rec('d2', 'Hiring: second round', 'Done', at(22, 14), { tags: ['hiring'], people: ['Mara', 'Bram'], minutes: 33, output: 'hiring' }),
  rec('done', 'Weekly sync', 'Done', at(22, 10), { minutes: 45 }),
  rec('fail', 'Voice note on the train', 'Failed', at(21, 18, 20), { reason: 'speech-auth', tags: [], people: ['Mara'], minutes: 6 }),
  rec('quota', 'Retro sprint 48', 'BlockedQuota', at(21, 16), { reason: 'claude-quota', minutes: 57 }),
  rec('d3', 'Design critique', 'Done', at(18, 11), { tags: ['design'], people: ['Mara', 'Noor'], processedAt: at(19, 11), minutes: 29, output: 'critique' }),
  rec('d4', 'Interview for the newsletter', 'Done', at(17, 15), { tags: ['interview'], people: ['Mara', 'Hendriks'], minutes: 48, typeId: 'T2', output: 'interview' }),
];

/* ================= what was said =================
   A finished text is a list of blocks, so that a screen can build it with textContent only:
   { h: 'Heading' } | { p: rich } | { ul: [rich] } | { table: { head, rows: [[cell]] } }.   rich = string or [string, { b: 'bold' }]. */
const OUTPUTS = {
  weekly: [
    { h: 'Summary' }, { p: 'The release moves to Thursday. The export fix is ready and only needs a review. Noor runs the regression test once Hendriks has sent the test data.' },
    { h: 'Decisions' }, { ul: [['The release moves to ', { b: 'Thursday' }, '.'], 'The export fix goes in after one review.'] },
    { h: 'Action items' }, { table: { head: ['Action', 'Owner', 'Deadline'], rows: [['Tell the team about the new date', 'Bram', 'Today'], ['Ask Hendriks for the test data', 'Bram', 'This afternoon'], ['Run the regression test', 'Noor', 'Wednesday'], ['Send the budget numbers', 'Bram', 'Friday']] } },
    { h: 'Still open' }, { p: 'Nobody said who reviews the export fix. Mara picks it up in the stand-up of tomorrow.' },
  ],
  release: [
    { h: 'Summary' }, { p: 'The first release of the year goes out on Thursday 14 January. It holds the new export, the shorter sign-up and nothing else. Everything that is not ready by the 8th moves to February.' },
    { h: 'Decisions' }, { ul: [['The release date is ', { b: 'Thursday 14 January' }, '.'], ['Noor and the testers ', { b: 'run the regression test' }, ' before it.'], 'The new dashboard waits for February.'] },
    { h: 'Action items' }, { table: { head: ['Action', 'Owner', 'Deadline'], rows: [['Freeze the list of changes', 'Bram', 'Friday 8 January'], ['Run the regression test', 'Noor', 'Tuesday 12 January'], ['Send the January budget', 'Bram', 'Friday']] } },
  ],
  hiring: [
    { h: 'Summary' }, { p: 'Two of the four candidates go to the last round. Mara liked how the first one asked back; Bram wants to see code from the second.' },
    { h: 'Decisions' }, { ul: ['Two candidates get an invitation for January.', ['The case takes ', { b: 'two hours at most' }, ', at home.']] },
    { h: 'Action items' }, { table: { head: ['Action', 'Owner', 'Deadline'], rows: [['Write to all four candidates', 'Mara', 'Today'], ['Prepare the case', 'Bram', 'Monday 4 January']] } },
  ],
  critique: [
    { h: 'Summary' }, { p: 'The new sign-up has one step too many. Noor shows a version without the address, and that is the one to build.' },
    { h: 'Decisions' }, { ul: ['The address moves to the first order.', 'The progress dots go.'] },
  ],
  interview: [
    { h: 'How did it start?' }, { p: 'With a drawer full of notes that nobody read. Hendriks wrote down every visit for eleven years, and then found that he only ever looked for one thing: what did we promise?' },
    { h: 'What changed?' }, { p: 'He stopped writing during the talk. "People tell you more when you look at them."' },
    { h: 'What would you tell a beginner?' }, { ul: ['Ask one question less than you planned.', 'Write down the promise, not the talk.'] },
  ],
};

const SAY = ['Shall we start with the release?', 'Yes. The export still breaks on empty fields.', 'I fixed that yesterday, it only needs a revue.', 'Then we move the release to Thursday.', 'Thursday works. I will tell the team.', 'Can Noor run the regression test before that?', 'I can, but I need the test data from Hendriks.', 'I will ask Hendriks for it this afternoon.', 'Good. Then the last point: the budget for January.', 'I will send the numbers on Friday.', 'Is that the whole year or only January?', 'January, I think. The rest comes after the metro.', 'Fine. Does anybody have something else?', 'The new colleague starts on the forth.', 'I will show her around. Coffee first.', 'Then we are done. Thank you all.'];
const WHO = ['Mara', 'Bram', 'Noor', 'Mara', 'Bram', 'Mara', 'Noor', 'Bram', 'Mara', 'Bram', 'Noor', 'Mara', 'Mara', 'Noor', 'Bram', 'Mara'];
/** Word for word: [{ n, who, text, at }], at in seconds. */
const TRANSCRIPT = SAY.map((text, i) => ({ n: i + 1, who: WHO[i], text, at: 4 + i * 11 }));
const line = (n) => ({ n, who: WHO[n - 1], text: SAY[n - 1] });

const QUESTIONS = () => [
  { id: 'q1', text: 'Do Noor and the testers run the regression test?', changes: 'This changes who does it.', why: 'Noor said yes, but only with the test data.', options: ['Yes', 'No'], line: 7, context: [line(6), line(7), line(8)], answer: null },
  { id: 'q2', text: 'Which budget does Bram send on Friday?', changes: 'This changes a to-do.', why: 'Noor asked, and Mara was not sure.', options: ['January', 'The whole of 2027'], line: 10, context: [line(10), line(11), line(12)], answer: null },
  { id: 'q3', text: 'Is Hendriks a client or a colleague?', changes: 'I want to know who this is.', why: 'It changes how I write the summary.', options: ['A client', 'A colleague'], line: 8, context: [line(7), line(8), line(9)], answer: null },
];
/** Voices to name. think: the name she suggests, with the reason. name: what you chose. */
const VOICES = () => [
  { id: 'v1', label: 'Guest-1', quote: 'Shall we start with the release? I have the list here, it is shorter than last time.', seconds: 7, think: 'Mara', reason: 'This voice opens the meeting', name: null, seed: 3 },
  { id: 'v2', label: 'Guest-2', quote: 'Thursday works. I will tell the team.', seconds: 4, think: 'Bram', reason: 'This voice will tell the team', name: null, seed: 8 },
  { id: 'v3', label: 'Guest-3', quote: 'I can, but I need the test data from Hendriks. Without it the test says nothing.', seconds: 6, think: null, reason: null, name: null, seed: 14 },
];
/** Word for word: doubts are open until you answer, corrections are done and can go back. */
const DOUBTS = () => [
  { id: 'w1', n: 3, heard: 'revue', likely: 'review', state: 'open' }, { id: 'w2', n: 12, heard: 'metro', likely: 'retro', state: 'open' }, { id: 'w3', n: 14, heard: 'forth', likely: 'fourth', state: 'open' },
];
const CORRECTIONS = () => [
  { id: 'c1', n: 2, before: 'exsport', after: 'export', state: 'kept' }, { id: 'c2', n: 7, before: 'Hendrix', after: 'Hendriks', state: 'kept' }, { id: 'c3', n: 8, before: 'Hendrix', after: 'Hendriks', state: 'kept' }, { id: 'c4', n: 6, before: 'regresion', after: 'regression', state: 'kept' },
];

const TYPES = () => [
  { id: 'T1', name: 'Meeting', prompt: 'Write a summary, the decisions and the action items.', says: 'Writing it up', isDefault: true, used: 8 },
  { id: 'T2', name: 'Interview', prompt: 'Write the questions and the answers. Keep the best quotes as they were said.', says: '', used: 1 },
  { id: 'T3', name: 'Thinking out loud', prompt: 'Put my thoughts in order. Do not make them nicer than they are.', says: 'Untangling your thoughts', used: 0 },
];
const USERS = () => [
  { id: '1', login: 'mara', name: 'Mara', role: 'Admin', me: true, status: 'active' }, { id: '2', login: 'bram-d', name: 'Bram', role: 'User', status: 'active' }, { id: '3', login: 'noor', name: 'Noor', role: 'User', status: 'removed' },
];
const REQUESTS = () => [{ id: '4', login: 'joost', name: 'Joost', askedAt: at(23, 9) }];
const SETTINGS = () => ({
  speech: { host: 'example.cognitiveservices.azure.com', last4: '1234', state: 'ok', tested: at(22, 9) },
  claude: { last4: '9876', state: 'ok', tested: at(22, 9), expires: new Date(2027, 7, 1).toISOString() },
  steps: [
    { id: 'correct', name: 'Correct', purpose: 'Fix the obvious mistakes', model: 'haiku', on: true, canOff: true }, { id: 'speakers', name: 'Who is who', purpose: 'Suggest a name for each voice', model: 'haiku', on: true, canOff: true }, { id: 'output', name: 'Write it up', purpose: 'Write the text you read', model: 'sonnet', on: true, canOff: false },
  ],
});
const PEOPLE = () => [['Mara', 11], ['Bram', 8], ['Noor', 7], ['Hendriks', 2], ['Joost', 1], ['Sanne', 1]].map(([name, count]) => ({ name, count }));
const TAGS = () => [['weekly', 4], ['client', 1], ['tech', 1], ['finance', 1], ['hiring', 1], ['design', 1], ['interview', 1]].map(([name, count]) => ({ name, count }));

/* ================= the store ================= */
const clone = (o) => JSON.parse(JSON.stringify(o));
export function createStore() {
  const subs = new Set();
  let scene = null, tick = 0;
  const all = RECORDINGS();
  const s = {
    me: { id: '1', name: 'Mara', login: 'mara', role: 'Admin' },
    types: TYPES(), users: USERS(), requests: REQUESTS(), settings: SETTINGS(), people: PEOPLE(), tags: TAGS(),
    questions: QUESTIONS(), voices: VOICES(), doubts: DOUBTS(), corrections: CORRECTIONS(), transcript: TRANSCRIPT,
    /** Files on their way in. The add screen owns them. */ uploads: [],
    /** What the list shows. */ filter: { tab: 'open', text: '', people: [], tags: [], states: [], period: 'all', sort: 'recorded' },
    /** Ids that are selected for a bulk action. */ selected: new Set(),

    /** All recordings, newest first. In the scene `empty` there are none. */
    get recordings() { return scene === 'empty' ? [] : all; },
    get(id) { return all.find((r) => r.id === id) ?? null; },
    output: (r) => OUTPUTS[r.output] ?? OUTPUTS.weekly,
    typeName: (r) => s.types.find((t) => t.id === r.typeId)?.name ?? null,

    /** Changes a recording and tells everybody. Gives a function that puts it back (for Undo). */
    update(id, patch) { const r = s.get(id); if (!r) return () => {}; const old = {}; for (const k in patch) old[k] = clone(r[k] ?? null); Object.assign(r, patch); s.emit(); return () => { Object.assign(r, old); s.emit(); }; },
    /** Removes recordings. Gives the undo. */
    remove(ids) { const gone = [ids].flat().map((id) => [all.findIndex((r) => r.id === id), s.get(id)]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]); for (const [, r] of gone) all.splice(all.indexOf(r), 1); s.emit(); return () => { for (const [i, r] of gone) all.splice(i, 0, r); s.emit(); }; },
    add(r) { const n = { ...rec(`n${++tick}`, 'Recording', 'Queued', NOW.toISOString()), ...r }; all.unshift(n); s.emit(); return n; },

    needs: () => s.recordings.filter((r) => info(r).needs && !r.processedAt),
    /** What the pane opens by itself: the newest that needs you, else the newest finished one that is open. */
    next: (except) => s.needs().find((r) => r.id !== except) ?? s.recordings.find((r) => r.state === 'Done' && !r.processedAt && r.id !== except) ?? null,
    /** The recordings the list shows now. */
    visible() {
      const f = s.filter, has = (v) => v.toLowerCase().includes(f.text.trim().toLowerCase());
      return s.recordings.filter((r) => (f.tab === 'all' || (f.tab === 'needs' ? info(r).needs && !r.processedAt : f.tab === 'processed' ? r.processedAt : !r.processedAt))
        && (!f.text.trim() || [r.title, ...r.people, ...r.tags].some(has)) && (!f.people.length || f.people.some((p) => r.people.includes(p))) && (!f.tags.length || f.tags.some((t) => r.tags.includes(t)))
        && (!f.states.length || f.states.includes(info(r).word)) && (f.period === 'all' || (NOW - new Date(r.recordedAt)) / 864e5 < ({ today: 0.6, week: 3, month: 31 }[f.period] ?? 1e9)));
    },
    filterCount: () => s.filter.people.length + s.filter.tags.length + s.filter.states.length + (s.filter.period !== 'all') + (s.filter.sort !== 'recorded'),

    /** Puts one recording (and what belongs to its screen) back to how it was, so that a screen can be opened again from the demo bar. */
    reset(id) { const fresh = RECORDINGS(), f = fresh.find((r) => r.id === id); if (f) { const have = s.get(id); if (have) { for (const k of Object.keys(have)) if (!(k in f)) delete have[k]; Object.assign(have, f); } else { all.push(f); all.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)); } } if (id === 'ask') s.questions = QUESTIONS(); if (id === 'who') s.voices = VOICES(); if (id === 'done') { s.doubts = DOUBTS(); s.corrections = CORRECTIONS(); } s.emit(); },
    /** A scene is a state of the whole product: 'empty' (no recordings), 'notoken' (Claude has no token). null is the normal day. */
    setScene(name) { if (name === scene) return; if (scene === 'notoken') { Object.assign(s.get('quota') ?? {}, { state: 'BlockedQuota', reason: 'claude-quota' }); s.settings.claude.state = 'ok'; } scene = name; if (name === 'notoken') { Object.assign(s.get('quota') ?? {}, { state: 'BlockedAuth', reason: 'claude-auth' }); s.settings.claude.state = 'missing'; } s.emit(); },
    get scene() { return scene; },

    /** Call this after you change something directly (s.filter.tab = 'all'; s.emit()). */
    emit() { for (const f of [...subs]) f(); },
    on(f) { subs.add(f); return () => subs.delete(f); },
  };
  return s;
}

/* ================= dates: one formatter for everything ================= */
const LOC = 'en-GB', DAY = 864e5, day0 = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const fmt = (d, o) => new Intl.DateTimeFormat(LOC, o).format(d).replace(/^(\w{3}), /, '$1 ');
/** when(iso): "Today, 14:10", "Tue 22 Dec, 10:00". 'time', 'day' or 'long' give a part. A year shows only when it is another year. */
export function when(value, part) {
  const d = new Date(value), other = d.getFullYear() !== NOW.getFullYear() ? { year: 'numeric' } : {}, time = fmt(d, { hour: '2-digit', minute: '2-digit' });
  if (part === 'time') return time;
  if (part === 'long') return fmt(d, { day: 'numeric', month: 'long', ...other });
  const back = Math.round((day0(NOW) - day0(d)) / DAY), day = back === 0 ? 'Today' : back === 1 ? 'Yesterday' : fmt(d, { weekday: 'short', day: 'numeric', month: 'short', ...other });
  return part === 'day' ? day : `${day}, ${time}`;
}
/** Groups for the list: [{ key, label, span, rows }]. */
export function groups(list) {
  const monday = (d) => { const x = day0(d); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; }, out = [];
  for (const r of list) {
    const d = new Date(r.recordedAt), weeks = Math.round((monday(NOW) - monday(d)) / DAY / 7);
    const [key, label] = day0(d) >= day0(NOW) ? ['today', 'Today'] : weeks === 0 ? ['week', 'This week'] : weeks === 1 ? ['last', 'Last week'] : ['older', 'Earlier'];
    let g = out.find((x) => x.key === key); if (!g) out.push(g = { key, label, rows: [] }); g.rows.push(r);
  }
  for (const g of out) { const a = new Date(g.rows.at(-1).recordedAt), b = new Date(g.rows[0].recordedAt), f = new Intl.DateTimeFormat(LOC, { day: 'numeric', month: 'short' }); g.span = g.key === 'today' ? fmt(b, { weekday: 'short', day: 'numeric', month: 'short' }) : f.formatRange(a, b).replace('–', ' to ').replace(/\s+/g, ' '); }
  return out;
}
/** The time in a row: only what the group head does not say. */
export const rowTime = (r, key) => key === 'today' ? when(r.recordedAt, 'time') : fmt(new Date(r.recordedAt), key === 'older' ? { day: 'numeric', month: 'short' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', '');
export const minutes = (m) => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim();
