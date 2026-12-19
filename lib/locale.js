/* How dates and numbers are written. LOCALE is a language tag like en-US, en-GB or en-CA (default en-US).
   The time zone is the process's own: set TZ, for example TZ=America/Toronto. */
'use strict';

function valid(tag) {
  try { return Intl.getCanonicalLocales(String(tag || '').trim())[0] || ''; } catch (e) { return ''; }
}

const LOCALE = valid(process.env.LOCALE) || 'en-US';

module.exports = { LOCALE, valid };
