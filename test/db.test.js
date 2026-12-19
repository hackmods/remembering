'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { open, tx, currentVersion, LATEST, MIGRATIONS } = require('../lib/db');

function memdb() { return open(':memory:'); }

test('tx commits and returns the function result', () => {
  const db = memdb();
  db.exec('CREATE TABLE t (a)');
  assert.equal(tx(db, () => { db.prepare('INSERT INTO t VALUES (1)').run(); return 'ok'; }), 'ok');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 1);
});

test('tx rolls back when the function throws', () => {
  const db = memdb();
  db.exec('CREATE TABLE t (a)');
  assert.throws(() => tx(db, () => { db.prepare('INSERT INTO t VALUES (1)').run(); throw new Error('boom'); }), /boom/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 0);
  // and the connection is usable (no dangling transaction)
  tx(db, () => db.prepare('INSERT INTO t VALUES (2)').run());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 1);
});

test('tx throws when the function returns a Promise, and rolls back', async () => {
  const db = memdb();
  db.exec('CREATE TABLE t (a)');
  assert.throws(() => tx(db, async () => { db.prepare('INSERT INTO t VALUES (1)').run(); }), /Promise/);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 0);
  assert.equal(db.isTransaction, false, 'no transaction left open');
  tx(db, () => db.prepare('INSERT INTO t VALUES (3)').run());
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM t').get().n, 1);
});

test('migrations create the tables and record the version', () => {
  const db = memdb();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
  for (const t of ['entries', 'media', 'drafts', 'uploads', 'moderators', 'magic_links', 'sessions', 'auth_limits', 'audit',
    'revisions', 'requests', 'jobs', 'counters', 'exports', 'tokens', 'settings']) assert.ok(tables.includes(t), 'missing table ' + t);
  assert.ok(tables.length >= 16, 'tables: ' + tables.join(','));
  assert.equal(currentVersion(db), LATEST);
  assert.equal(LATEST, MIGRATIONS[MIGRATIONS.length - 1].version);
});

test('opening twice is idempotent and foreign keys are on', () => {
  const db = memdb();
  const before = currentVersion(db);
  require('../lib/db').migrate(db);
  assert.equal(currentVersion(db), before);
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
});
