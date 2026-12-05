export const NOT_ATTENDEE = 'Not an attendee';

const nav = (index, count) => ({ canPrev: index > 0, canNext: index < count - 1 });

/** index is 0-based. */
export const labelState = (labels, index) => ({ title: `${labels[index].label} · ${index + 1} of ${labels.length}`, ...nav(index, labels.length) });

/** index is 0-based. */
export const excerptState = (excerpts, index) => ({ label: `Excerpt ${index + 1} of ${excerpts.length}`, ...nav(index, excerpts.length) });

/** choices: { label: select value }. "Not an attendee" becomes null. */
export const namesPayload = (choices) => ({ names: Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, v === NOT_ATTENDEE ? null : v])) });

/** The select value for a label: the saved name, else Claude's proposal, else "Not an attendee". The API sends no saved value for an unsaved label. */
export const startChoice = (l, attendees) => [l.saved, l.proposal?.attendee].find((n) => n && attendees.includes(n)) ?? NOT_ATTENDEE;
