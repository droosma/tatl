// "Play the story": one recording from the first file to the last word. Each step changes the store, opens a screen and waits.
const state = (s) => (store) => store.update('ask', { state: s });
const id = { id: 'ask' };
export const STORY = [
  { do: (s) => s.reset('ask'), go: 'home', ms: 2600 },
  { go: 'add', ms: 5000 },
  { do: state('Transcribing'), go: 'progress', params: id, ms: 5500 },
  { do: state('AwaitingSpeakers'), go: 'who', params: { ...id, auto: '1' }, ms: 6600 },
  { do: state('AwaitingAnswers'), go: 'questions', params: { ...id, auto: '1' }, ms: 6600 },
  { do: state('Finalizing'), go: 'write', params: id, ms: 9200 },
  { do: state('Done'), go: 'read', params: { ...id, fresh: '1' }, ms: 9000 },
];
