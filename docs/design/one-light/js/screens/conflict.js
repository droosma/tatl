// The editor when somebody saved the same text on another device. Only for the demo bar: it opens the editor in that state.
import edit from './edit.js';
export default { ...edit, route: 'conflict', render: (root, ctx, params) => edit.render(root, ctx, { ...params, conflict: true }) };
