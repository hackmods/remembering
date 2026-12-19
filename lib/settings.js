/* ==========================================================================
   Site settings, kept as JSON values in the settings table. Everything a
   visitor reads about the person lives here, not in the code: /admin/setup
   asks for the basics the first time, and /admin/settings has the rest.

   A default may say {first}, {name}, {they}, {them} or {their}: get() fills
   them in, so the starting text is right as soon as the name and pronouns
   are. Text someone has saved is returned exactly as they wrote it.
   ========================================================================== */

'use strict';

const { PROMPTS, DEFAULT_CHAPTER_ORDER, DEFAULT_RELATIONSHIPS, OTHER, slug } = require('./content');
const { words: makeWords, PRONOUNS } = require('./words');
const { LOCALE } = require('./locale');

const DEFAULTS = {
  setup_done: false,      // until the basics are in, visitors see "being set up" and moderators land on /admin/setup
  display_name: '',       // the name people knew: "Nell Hartwood"
  full_name: '',          // the name on the memorial card, when it's different: "Eleanor Hartwood"
  short_name: '',         // what to call the person in a sentence; empty uses the first word of display_name
  pronouns: 'they',       // she | he | they
  born: '',
  died: '',
  hometown: '',
  site_name: 'Remembering {name}',
  tagline: '',
  intro: '{first} meant a great deal to a lot of us. This is a place to keep the stories, the pictures and the voices. Share a memory, read what others remember, and help us put it all into a book for {their} family and for everyone who loved {them}.',
  site_about: 'Friends and family made this so the people who knew {first} could share what {they} meant to them, and so {their} family could keep it.',
  about_md: '',
  service_md: '',
  share_intro: "A story, a photo, a voice memo, or just a few words. Short is fine; long is fine. You don't need an account.",
  notes_title: "{first}'s advice",   // the page of 'advice' memories; empty takes it out of the menu
  notes_intro: 'Things {first} said that people still carry with them.',
  fund_label: '',
  fund_url: '',
  elsewhere: [],          // [{ title, url, by }]
  timeline: [],           // [{ year, text }]
  relationships: DEFAULT_RELATIONSHIPS,   // [{ key, label, short, retired? }]: the answers to "How you knew {them}"
  places: [],             // suggestions for the share form's "Where was it?"
  deadline: '',           // YYYY-MM-DD: the date the book is put together
  after_deadline: 'late', // late: keep taking memories (may miss the book) | closed
  family_passcode_hash: '',
  chapter_titles: {},     // { promptKey: 'Custom title' }
  chapter_order: DEFAULT_CHAPTER_ORDER,
  book_title: '{name}',
  book_subtitle: 'Memories from the people who knew {them}',
  book_dedication: 'For {their} family, and for everyone who loved {them}.',
  book_foreword: '',
  book_imprint: 'Made by friends and family, and given away or sold at cost. Not for profit.',
  book_closing: 'Thank you, {first}.',
  book_portrait: true,      // the portrait on the title page
  book_order: 'featured',   // inside each chapter: featured | shared | year (when it happened) | hand (Book & exports → Arrange)
  book_back_text: 'Stories, pictures and voices from the people who knew {name}: family, friends, and everyone whose life {they} touched.',
  book_pdf_media: '',
  limits: { photoMB: 50, videoMB: 2048, audioMB: 200, maxFiles: 40, maxTotalMB: 4096, reserveGB: 5 },
  portrait_media: '',
  examples_version: 0,      // which set of example memories the demo (EXAMPLES=1) has
  glass_enabled: false,     // the "Raise a glass" button: off until someone chooses it in Settings
  book_chapters_on_right: false, // print-book habit: each chapter opens on a right-hand page (adds blank pages)
  noindex: false,
  final_domain: false     // the owner ticks this once PUBLIC_URL is the permanent domain (QR codes in the book)
};

module.exports = function createSettings(db) {
  const cache = new Map();   // saved values only: defaults depend on the name, so they're filled in fresh

  function saved(key) {
    if (!cache.has(key)) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      let v;
      if (row) { try { v = JSON.parse(row.value); } catch (e) {} }
      cache.set(key, v);
    }
    return cache.get(key);
  }

  function get(key) {
    const v = saved(key);
    if (key === 'limits') return Object.assign({}, DEFAULTS.limits, v || {});
    if (v !== undefined) return v;
    if (key === 'site_name' && !saved('display_name')) return 'A memorial site';
    if (key === 'book_title' && !saved('display_name')) return 'Memories';
    const d = DEFAULTS[key];
    return typeof d === 'string' && d.includes('{') ? words().fill(d) : d;
  }

  function set(key, value) {
    if (!(key in DEFAULTS)) throw new Error('Unknown setting ' + key);
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
    cache.delete(key);
  }

  // Back to the starting value.
  function reset(key) { db.prepare('DELETE FROM settings WHERE key = ?').run(key); cache.delete(key); }

  function all() {
    const out = {};
    for (const k of Object.keys(DEFAULTS)) out[k] = get(k);
    return out;
  }

  /* ---------- the person ---------- */

  function words() { return makeWords({ name: saved('display_name'), short: saved('short_name'), pronouns: saved('pronouns') }); }

  // "Eleanor Hartwood, 1948 – 2024": the full name only when it adds something to the display name.
  function fullName() { const f = String(get('full_name') || '').trim(); return f && f !== get('display_name') ? f : ''; }
  function nameLine() { return [fullName(), years()].filter(Boolean).join(', '); }
  // "Nell Hartwood (Eleanor Hartwood, 1948 – 2024)"
  function nameAndDates() { const l = nameLine(); return words().name + (l ? ` (${l})` : ''); }
  // The start of every download's file name.
  function fileBase() { return get('display_name') ? slug(get('display_name')) : 'memorial'; }

  /* ---------- prompts and relationships, in this person's words ---------- */

  const fillAll = (o, keys) => { const w = words(), out = Object.assign({}, o); for (const k of keys) out[k] = w.fill(o[k]); return out; };
  function prompt(key) { return fillAll(PROMPTS.find(p => p.key === key) || PROMPTS[PROMPTS.length - 1], ['label', 'chapter', 'hint']); }
  function prompts() { return PROMPTS.map(p => prompt(p.key)); }

  // Every one that a memory may have, the retired ones included.
  function knownRelationships() { return (get('relationships') || []).concat(OTHER).map(r => fillAll(r, ['label', 'short'])); }
  // The ones to offer.
  function relationships() { return knownRelationships().filter(r => !r.retired); }
  function relationship(key) { const list = knownRelationships(); return list.find(r => r.key === key) || list[list.length - 1]; }

  // Saves an edited list: [{ key?, label, short }]. A removed one that memories still use is kept as "retired", so
  // those memories keep their wording and it just isn't offered any more.
  function setRelationships(rows) {
    const before = get('relationships') || [];
    const taken = new Set([OTHER.key]), out = [];
    for (const r of (Array.isArray(rows) ? rows : []).slice(0, 30)) {
      const label = String((r && r.label) || '').trim().slice(0, 60);
      if (!label) continue;
      let key = before.some(b => b.key === r.key) && !taken.has(r.key) ? r.key : '';
      if (!key) { const base = slug(label, 30); key = base; for (let n = 2; taken.has(key) || before.some(b => b.key === key); n++) key = base + '-' + n; }
      taken.add(key);
      out.push({ key, label, short: String(r.short || '').trim().slice(0, 60) });
    }
    const used = db.prepare('SELECT 1 FROM entries WHERE relationship = ? LIMIT 1');
    for (const b of before) if (!taken.has(b.key) && used.get(b.key)) out.push({ key: b.key, label: b.label, short: b.short, retired: true });
    set('relationships', out);
  }

  // "1948 – 2024" from the stored dates.
  function years() {
    const b = String(get('born') || '').slice(0, 4), d = String(get('died') || '').slice(0, 4);
    return b && d ? `${b} – ${d}` : b || d || '';
  }

  // "March 14, 1948 – October 2, 2024", or the years when a date is partial.
  function lifeDates() {
    const f = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? new Date(d + 'T12:00:00Z').toLocaleDateString(LOCALE, { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : String(d || '').slice(0, 4);
    const b = f(get('born')), d = f(get('died'));
    return b && d ? `${b} – ${d}` : b || d || '';
  }

  // Is the share form still feeding the book? 'open' | 'late' | 'closed'.
  function sharing(now) {
    const dl = get('deadline');
    if (!dl) return 'open';
    const end = Date.parse(dl + 'T23:59:59');
    if (!Number.isFinite(end) || (now || Date.now()) <= end) return 'open';
    return get('after_deadline') === 'closed' ? 'closed' : 'late';
  }

  return { get, set, reset, all, words, fullName, nameLine, nameAndDates, fileBase, years, lifeDates, sharing,
    prompt, prompts, relationships, knownRelationships, relationship, setRelationships, DEFAULTS };
};

Object.assign(module.exports, { DEFAULTS, PRONOUNS });
