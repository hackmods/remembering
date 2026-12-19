'use strict';
/* "Raise a glass": one anonymous toast per visitor. It's off until a moderator turns it on in
   Settings (glass_enabled). The total is shown, on the home page and at the back of the book,
   only once it's big enough not to look lonely. */

const { LOCALE } = require('./locale');

const SHOW_FROM = 25;
const COOKIE = 'glass';

function count(db) {
  const r = db.prepare("SELECT value FROM counters WHERE key = 'glasses'").get();
  return r ? r.value : 0;
}

function raise(db) {
  db.prepare("INSERT INTO counters (key, value) VALUES ('glasses', 1) ON CONFLICT(key) DO UPDATE SET value = value + 1").run();
  return count(db);
}

// The number to show, or null while it's still small.
function shown(n) { return n >= SHOW_FROM ? n : null; }

// The sentence for the back of the book, or '' while the total is still small.
function bookLine(n, name) {
  return shown(n) ? `${n.toLocaleString(LOCALE)} people raised a glass to ${name} on the site.` : '';
}

function enabled(settings) { return !!settings.get('glass_enabled'); }

// The total to print in the book: none while the button is switched off.
function bookTotal(db, settings) { return enabled(settings) ? count(db) : 0; }

module.exports = { SHOW_FROM, COOKIE, count, raise, shown, bookLine, enabled, bookTotal };
