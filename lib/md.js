/* ==========================================================================
   A tiny, safe markdown subset for text moderators write in Settings
   (About, service details, the book's foreword). Everything is escaped
   first, so no HTML gets through.

     ## Heading, ### Heading     **bold**   *italic*   [text](https://…)
     - list items                blank line = new paragraph, single newline = <br>
   ========================================================================== */

'use strict';

const { raw, esc } = require('./html');

function inline(s) {
  return esc(s)
    .replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]{1,500}|mailto:[^\s)]{1,200})\)/g, (m, text, url) =>
      `<a href="${url.replace(/"/g, '&quot;')}" rel="noopener">${text}</a>`)
    .replace(/\*\*([^*\n][^*]*?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\s][^*\n]*?)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
}

// xhtml: true gives <br/> for the EPUB.
function md(text, opts) {
  const br = opts && opts.xhtml ? '<br/>' : '<br>';
  const blocks = String(text || '').replace(/\r\n?/g, '\n').trim().split(/\n{2,}/);
  const out = [];
  for (const b of blocks) {
    const lines = b.split('\n');
    const h = /^(#{2,3})\s+(.+)$/.exec(lines[0]);
    if (h && lines.length === 1) { out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (lines.every(l => /^\s*[-*]\s+/.test(l))) {
      out.push('<ul>' + lines.map(l => `<li>${inline(l.replace(/^\s*[-*]\s+/, ''))}</li>`).join('') + '</ul>');
      continue;
    }
    out.push('<p>' + lines.map(inline).join(br) + '</p>');
  }
  return raw(out.join('\n'));
}

module.exports = md;
module.exports.inline = inline;
