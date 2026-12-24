// The final text as Markdown and back, and as a page of its own. No DOM: blocks are the ones of OUTPUTS in data.js. Owner: area "reading".
const flat = (r) => [r].flat().map((x) => typeof x === 'string' ? x : `**${x.b}**`).join('');
/** Blocks to Markdown: what Copy, the download and the editor give. */
export const toMarkdown = (blocks) => blocks.map((b) => b.h ? `## ${b.h}` : b.p ? flat(b.p) : b.ul ? b.ul.map((x) => `- ${flat(x)}`).join('\n')
  : [`| ${b.table.head.join(' | ')} |`, `|${b.table.head.map(() => ' --- |').join('')}`, ...b.table.rows.map((r) => `| ${r.map(flat).join(' | ')} |`)].join('\n')).join('\n\n');

const rich = (s) => { const parts = s.split(/\*\*(.+?)\*\*/g).map((x, i) => i % 2 ? { b: x } : x).filter((x) => x !== ''); return parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : parts; };
const cells = (l) => l.replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
/** Markdown to blocks: headings, lists, tables, paragraphs, bold. Anything else stays a paragraph. */
export function fromMarkdown(md) {
  const out = []; let last = null;
  for (const raw of md.replace(/\r\n/g, '\n').split('\n')) {
    const l = raw.trim();
    if (!l) { last = null; continue; }
    if (/^#{1,6}\s+/.test(l)) { out.push({ h: l.replace(/^#+\s+/, '') }); last = null; }
    else if (/^[-*]\s+/.test(l)) { const x = rich(l.replace(/^[-*]\s+/, '')); if (last?.ul) last.ul.push(x); else out.push(last = { ul: [x] }); }
    else if (l.startsWith('|')) { if (/^\|[\s:|-]+$/.test(l)) continue; if (last?.table) last.table.rows.push(cells(l).map(rich)); else out.push(last = { table: { head: cells(l), rows: [] } }); }
    else if (last?.p) { last.src += ` ${l}`; last.p = rich(last.src); }
    else { last = { p: rich(l), src: l }; out.push(last); }
  }
  return out;
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]), html = (r) => [r].flat().map((x) => typeof x === 'string' ? esc(x) : `<strong>${esc(x.b)}</strong>`).join('');
/** The web page of a text: one file, ready to send. */
export const toPage = (title, sub, blocks) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><style>body{max-width:640px;margin:48px auto;padding:0 20px;font:17px/28px system-ui,sans-serif;color:#221D45;background:#FFFDF8}h1,h2{font-family:Palatino,"Palatino Linotype",Georgia,serif}h2{margin:32px 0 8px}table{width:100%;border-collapse:collapse}th,td{padding:10px 16px 10px 0;text-align:left;border-bottom:1px solid #ddd8ea}small{color:#5A5377}</style><h1>${esc(title)}</h1><small>${esc(sub)}</small>${blocks.map((b) => b.h ? `<h2>${esc(b.h)}</h2>` : b.p ? `<p>${html(b.p)}</p>` : b.ul ? `<ul>${b.ul.map((x) => `<li>${html(x)}</li>`).join('')}</ul>` : `<table><tr>${b.table.head.map((x) => `<th>${esc(x)}</th>`).join('')}</tr>${b.table.rows.map((r) => `<tr>${r.map((x) => `<td>${html(x)}</td>`).join('')}</tr>`).join('')}</table>`).join('')}</html>`;
