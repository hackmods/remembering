'use strict';
// The key behind sign-in codes, sealed links and cookies: SESSION_SECRET, or one made the first time and kept in the data folder.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function readOrCreate(file, make) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) {}
  const v = make();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, v, { mode: 0o600 });
  return v;
}

module.exports = (env, dataDir) => String(env.SESSION_SECRET || '').trim() ||
  readOrCreate(path.join(dataDir, '.session-secret'), () => crypto.randomBytes(32).toString('hex'));
