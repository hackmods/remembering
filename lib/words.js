/* ==========================================================================
   The words that depend on who the site is for: a name and pronouns.

   Text written in this repo says {first}, {they}, {them}, {their} and so on;
   fill() puts in the right ones. Sentences are written in the past tense, so
   the only verb that changes is {was}.
   ========================================================================== */

'use strict';

const PRONOUNS = {
  she: { label: 'she / her', they: 'she', them: 'her', their: 'her', was: 'was' },
  he: { label: 'he / him', they: 'he', them: 'him', their: 'his', was: 'was' },
  they: { label: 'they / them', they: 'they', them: 'them', their: 'their', was: 'were' }
};

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);

// o: { name, short, pronouns }. Before a name is set, the pronoun stands in for it.
function words(o) {
  const p = PRONOUNS[o.pronouns] || PRONOUNS.they;
  const name = String(o.name || '').trim() || p.them;
  const first = String(o.short || '').trim() || name.split(/\s+/)[0];
  const w = { name, first, they: p.they, them: p.them, their: p.their, was: p.was, They: cap(p.they), Them: cap(p.them), Their: cap(p.their) };
  w.fill = text => String(text == null ? '' : text).replace(/\{(\w+)\}/g, (all, k) => (typeof w[k] === 'string' ? w[k] : all));
  return w;
}

module.exports = { words, PRONOUNS };
