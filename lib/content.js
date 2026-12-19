/* ==========================================================================
   The fixed vocabulary: prompts (each one a chapter of the book), the usual
   ways people knew someone, and the ids printed in the book.

   {them}, {their} and {first} are filled in from Settings (lib/words.js).
   Read prompts and relationships through settings.prompt(), settings.prompts(),
   settings.relationship() and settings.relationships(), never from here, or
   people will see the braces.
   ========================================================================== */

'use strict';

const crypto = require('crypto');

// key: stored on the entry. label: what the share form offers. chapter: the book's chapter title (moderators can rename it).
const PROMPTS = [
  { key: 'advice', label: 'Best advice {they} gave you', chapter: 'Good Advice', hint: 'Something {they} said that stuck with you.' },
  { key: 'first', label: 'First time you met {them}', chapter: 'First Meetings', hint: 'Where you were, what {they} said, what you thought.' },
  { key: 'habit', label: 'A habit or saying you still think about', chapter: 'Habits and Sayings', hint: 'A phrase, a joke, the way {they} did things.' },
  { key: 'kind', label: 'Something kind nobody saw', chapter: 'Quiet Kindness', hint: 'The ride home, the phone call, the help {they} never mentioned.' },
  { key: 'photo', label: 'A photo and its story', chapter: 'Pictures', hint: 'Add the picture below and tell us what was going on.' },
  { key: 'early', label: 'The early years', chapter: 'The Early Years', hint: 'Growing up, school, first jobs, family life: stories others may not know.' },
  { key: 'now', label: "What you'd tell {them} now", chapter: 'If We Could Tell {Them}', hint: 'Say it here.' },
  { key: 'free', label: 'Just a memory', chapter: 'Stories', hint: 'Anything at all.' }
];
const PROMPT_KEYS = PROMPTS.map(p => p.key);

// The book's default running order: the early years, meeting {them}, what {they} taught people, the habits, the
// stories, the pictures, the kindness, and last, what people would say now.
const DEFAULT_CHAPTER_ORDER = ['early', 'first', 'advice', 'habit', 'free', 'photo', 'kind', 'now'];

// Where the list of "How you knew {them}" starts. Settings can change every one but "other", which is always there.
// label: the share form. short: after a name, as in "Sam, friend".
const OTHER = { key: 'other', label: 'Other', short: '' };
const DEFAULT_RELATIONSHIPS = [
  { key: 'family', label: 'Family', short: 'family' },
  { key: 'friend', label: 'Friend', short: 'friend' },
  { key: 'work', label: 'Worked together', short: 'colleague' },
  { key: 'neighbor', label: 'Neighbor', short: 'neighbor' },
  { key: 'school', label: 'School', short: 'from school' },
  { key: 'student', label: 'Learned from {them}', short: 'student' },
  { key: 'community', label: 'Club, team or community', short: 'from the community' }
];

// Ids people may type from a printed page: Crockford base32 without the look-alikes (no I, L, O, U, 0, 1).
const ID_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
function shortId(len) {
  len = len || 7;
  let out = '';
  const bytes = crypto.randomBytes(len * 2);
  for (let i = 0; out.length < len; i++) {
    const b = bytes[i % bytes.length];
    if (b < 240) out += ID_ALPHABET[b % 30];   // 240 = 8 * 30, so every letter is equally likely
    if (i > len * 8) return shortId(len);
  }
  return out;
}
// What someone typed: case, spaces and dashes forgiven.
function normalizeId(s) { return String(s || '').toUpperCase().replace(/[\s-]/g, '').slice(0, 12); }
const ID_RE = /^[2-9A-HJKMNP-TV-Z]{7}$/;

function longId() { return crypto.randomBytes(12).toString('base64url'); }
function token() { return crypto.randomBytes(24).toString('base64url'); }
function hashToken(raw) { return crypto.createHash('sha256').update(String(raw || ''), 'utf8').digest('hex'); }

function slug(s, max) {
  return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max || 40) || 'someone';
}

module.exports = {
  PROMPTS, PROMPT_KEYS, DEFAULT_CHAPTER_ORDER, DEFAULT_RELATIONSHIPS, OTHER,
  shortId, normalizeId, ID_RE, longId, token, hashToken, slug
};
