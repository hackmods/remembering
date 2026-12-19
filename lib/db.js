/* ==========================================================================
   The database: built-in node:sqlite, one file in DATA_DIR, WAL.

   Every request shares this one connection, so a transaction must never
   await: another request's writes would land inside it (and roll back with
   it). tx() runs fn synchronously and refuses one that returns a Promise.
   ========================================================================== */

'use strict';

const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending',          -- pending | approved | hidden | withdrawn
  name TEXT NOT NULL,
  relationship TEXT NOT NULL,
  prompt TEXT NOT NULL,
  chapter TEXT,                                    -- a moderator's override of the prompt's chapter
  title TEXT,
  body_original TEXT NOT NULL,                     -- exactly what they wrote; never changed
  body TEXT NOT NULL,                              -- what is shown (moderators may tidy it)
  pending_body TEXT,                               -- the contributor's own edit after approval, waiting for review
  pending_at INTEGER,
  year INTEGER,
  place TEXT,
  event TEXT,
  link_url TEXT,
  email TEXT,                                      -- private
  visibility TEXT NOT NULL DEFAULT 'public',       -- public | family
  book INTEGER NOT NULL DEFAULT 1,
  consent_rights INTEGER NOT NULL DEFAULT 0,
  notify_book INTEGER NOT NULL DEFAULT 0,
  featured INTEGER NOT NULL DEFAULT 0,
  rank INTEGER NOT NULL DEFAULT 0,
  on_behalf_of TEXT,                               -- the moderator who added it for someone
  note TEXT,                                       -- moderators' notes
  flag TEXT,                                       -- why the spam checks held it back, if they did
  manage_token_hash TEXT,
  ip_hash TEXT,
  draft_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  approved_at INTEGER,
  approved_by TEXT,
  withdrawn_at INTEGER
);
CREATE INDEX entries_status ON entries(status, created_at);
CREATE INDEX entries_email ON entries(email);
CREATE UNIQUE INDEX entries_manage ON entries(manage_token_hash);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  entry_id TEXT REFERENCES entries(id) ON DELETE CASCADE,
  draft_id TEXT,
  purpose TEXT NOT NULL DEFAULT 'entry',           -- entry | portrait | bookpdf
  kind TEXT NOT NULL,                              -- photo | video | audio
  original_name TEXT,
  mime TEXT,
  ext TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT,
  status TEXT NOT NULL DEFAULT 'processing',       -- processing | ready | failed
  error TEXT,
  w INTEGER, h INTEGER, duration REAL,
  variants TEXT,                                   -- JSON: which derivative files exist
  caption TEXT, alt TEXT, transcript TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  rotate INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  low_dpi INTEGER NOT NULL DEFAULT 0,
  source TEXT,                                     -- upload | recorder
  offsite_at INTEGER,
  offsite_verified_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX media_entry ON media(entry_id, position);
CREATE INDEX media_draft ON media(draft_id);

CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  ip_hash TEXT,
  entry_id TEXT,
  by_moderator TEXT,
  purpose TEXT NOT NULL DEFAULT 'entry',
  created_at INTEGER NOT NULL
);

CREATE TABLE uploads (
  id TEXT PRIMARY KEY,
  draft_id TEXT,
  entry_id TEXT,
  name TEXT,
  type TEXT,
  kind TEXT,
  size INTEGER NOT NULL,
  received INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  media_id TEXT
);

CREATE TABLE moderators (
  email TEXT PRIMARY KEY,
  name TEXT,
  role TEXT NOT NULL DEFAULT 'moderator',          -- owner | moderator
  alerts TEXT NOT NULL DEFAULT 'digest',           -- immediate | digest (hourly) | daily | off
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  last_login_at INTEGER,
  last_digest_at INTEGER
);

CREATE TABLE magic_links (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  code_hmac TEXT NOT NULL,
  code_tries INTEGER NOT NULL DEFAULT 0,
  next_path TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX magic_links_email ON magic_links(email, created_at);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX sessions_email ON sessions(email);

CREATE TABLE auth_limits (bucket TEXT PRIMARY KEY, started_at INTEGER NOT NULL, count INTEGER NOT NULL);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entry_id TEXT,
  detail TEXT
);
CREATE INDEX audit_entry ON audit(entry_id, at);

CREATE TABLE revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  field TEXT NOT NULL,
  before TEXT,
  after TEXT
);
CREATE INDEX revisions_entry ON revisions(entry_id, at);

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  entry_id TEXT,
  message TEXT NOT NULL,
  contact TEXT,
  status TEXT NOT NULL DEFAULT 'open',             -- open | done
  created_at INTEGER NOT NULL,
  handled_by TEXT,
  handled_at INTEGER
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lane TEXT NOT NULL,                              -- fast | video | offsite | export
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued',           -- queued | running | done | failed
  attempts INTEGER NOT NULL DEFAULT 0,
  run_after INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX jobs_queue ON jobs(lane, status, run_after, id);

CREATE TABLE counters (key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0);

CREATE TABLE exports (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                              -- originals | archive | epub
  edition TEXT NOT NULL DEFAULT 'public',
  status TEXT NOT NULL DEFAULT 'queued',           -- queued | running | done | failed
  files TEXT,                                      -- JSON [{name, bytes}]
  progress TEXT,
  error TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE tokens (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                              -- backup
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
`
  },
  {
    // Where each memory sits in the book when it is arranged by hand (Book & exports → Arrange).
    version: 2,
    sql: `ALTER TABLE entries ADD COLUMN book_pos INTEGER;`
  }
];

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function currentVersion(db) { return db.prepare('PRAGMA user_version').get().user_version; }

function migrate(db) {
  const applied = [];
  for (const m of MIGRATIONS) {
    if (currentVersion(db) >= m.version) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    applied.push(m.version);
  }
  return applied;
}

function open(file) {
  const db = new DatabaseSync(file);
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL');
  migrate(db);
  return db;
}

// Runs fn inside one transaction and hands back what it returns. fn must be synchronous.
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  let out;
  try { out = fn(); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  if (out && typeof out.then === 'function') {
    db.exec('ROLLBACK');
    throw new Error('tx(): the function returned a Promise. Transactions must not await.');
  }
  db.exec('COMMIT');
  return out;
}

module.exports = { open, migrate, currentVersion, tx, MIGRATIONS, LATEST };
