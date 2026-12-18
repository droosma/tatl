/**
 * The one place where HTML from the server goes into innerHTML: the rendered output of a recording
 * (reading pane) and of a trial (Settings). The server renders it with the same renderer, never from raw input.
 */
export function setOutputHtml(node, html) { node.innerHTML = html; }
