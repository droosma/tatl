// No recordings yet. The frame shows no list, no search and no tabs then (css/list.css, [data-none]); home draws the stage.
import home from './home.js';
export default { ...home, route: 'empty', title: 'No recordings yet' };
