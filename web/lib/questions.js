/** Body for POST .../answers: a blank answer becomes null (the question stays open). */
export function answersPayload(values) {
  return { answers: values.map((v) => (v.trim() === '' ? null : v)) };
}

/** 2 -> 'L0002' */
export function contextLabel(line) {
  return 'L' + String(line).padStart(4, '0');
}
