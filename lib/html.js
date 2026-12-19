/* ==========================================================================
   Escaped HTML templates.

   html`<p>${name}</p>` escapes every interpolated value. Values that are already
   HTML (another html`` result, or raw(...)) go in as they are. Arrays are joined.
   null, undefined and false render as nothing, so `${cond && html`...`}` works.
   ========================================================================== */

'use strict';

class Safe {
  constructor(s) { this.s = String(s); }
  toString() { return this.s; }
}

const raw = s => new Safe(s == null ? '' : s);

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function part(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  return esc(v);
}

function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new Safe(out);
}

// Text someone typed, shown as paragraphs: blank lines split paragraphs, single newlines become <br>.
// Bare http(s) links become links (rel=nofollow ugc, new tab).
function paragraphs(text) {
  const t = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!t) return raw('');
  return raw(t.split(/\n{2,}/).map(p => '<p>' + linkify(esc(p)).replace(/\n/g, '<br>') + '</p>').join('\n'));
}

function linkify(escaped) {
  return escaped.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)'"&]/g, u =>
    `<a href="${u}" rel="nofollow ugc noopener" target="_blank">${u.length > 60 ? u.slice(0, 57) + '…' : u}</a>`);
}

// JSON for a <script type="application/json"> block: < can't close the tag.
function jsonScript(id, data) {
  return raw(`<script type="application/json" id="${esc(id)}">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`);
}

module.exports = { html, raw, esc, paragraphs, linkify, jsonScript, Safe };
