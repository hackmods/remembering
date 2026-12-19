#!/usr/bin/env node
/* Prints a sign-in link, for the first visit or when email isn't working. Anyone who can run this can
   already read the database, so it gives away nothing new. The link works once, for 20 minutes.
     node scripts/sign-in-link.js [email]      (default: the first address in ADMIN_EMAILS)
     docker compose exec memorial node scripts/sign-in-link.js */
'use strict';

const path = require('path');
const fs = require('fs');
const { open } = require('../lib/db');
const createAuth = require('../lib/auth');
const readSecret = require('../lib/secret');

const env = Object.assign({}, process.env);
// On a laptop, the same folder and owner as `npm run dev`.
if (env.NODE_ENV !== 'production') {
  env.DATA_DIR = env.DATA_DIR || path.join(__dirname, '..', 'data-dev');
  env.ADMIN_EMAILS = env.ADMIN_EMAILS || 'owner@example.test';
}
const dataDir = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(dataDir, { recursive: true });
// Only the database and sign-in, never the whole app: starting that puts the live server's running jobs back in the queue.
const db = open(path.join(dataDir, 'memorial.db'));
try {
  const auth = createAuth({ db, secret: readSecret(env, dataDir), ownerEmails: env.ADMIN_EMAILS || '' });
  const email = String(process.argv[2] || auth.owners[0] || '').trim();
  if (!email) throw new Error('Set ADMIN_EMAILS first: nobody can sign in without it.');
  if (!auth.member(email)) throw new Error(`${email} isn't an owner (ADMIN_EMAILS) or an invited moderator.`);
  const s = auth.startSignIn(email, '/admin');
  const base = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || `http://localhost:${env.PORT || 3000}`;
  console.log(`Sign in as ${email} (once, in the next 20 minutes):\n${base}/auth/verify?t=${encodeURIComponent(s.token)}`);
} catch (e) { console.error(e.message); process.exitCode = 1; }
db.close();
