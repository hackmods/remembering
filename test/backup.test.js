'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { boot, makeEntry, H, OWNER } = require('./helpers');

let t, pub, fam, token;
before(async () => {
  t = await boot();
  pub = await makeEntry(t.app, { name: 'Pam', body: 'public' }, { photo: true, approve: true });
  fam = await makeEntry(t.app, { name: 'Fay', body: 'family', visibility: 'family' }, { photo: true, approve: true });
  await makeEntry(t.app, { name: 'Pete', body: 'pending' });
  token = t.app.auth.newBackupToken('test', OWNER);
});
after(async () => { await t.close(); });
beforeEach(() => H.resetLimits());

const today = () => new Date().toISOString().slice(0, 10);
const bearer = tok => ({ Authorization: 'Bearer ' + tok });

test('ops.backup() writes memorial-YYYY-MM-DD.db that opens and matches the live data', () => {
  const file = t.app.ops.backup();
  assert.equal(file, path.join(t.dir, 'backups', `memorial-${today()}.db`));
  assert.ok(fs.statSync(file).size > 0);
  assert.equal(fs.existsSync(file + '.tmp'), false);
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    const n = d => d.prepare('SELECT COUNT(*) AS n FROM entries').get().n;
    assert.equal(n(copy), 3);
    assert.equal(n(copy), n(t.app.db));
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM media').get().n, 2);
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(copy.prepare('PRAGMA user_version').get().user_version, t.app.db.prepare('PRAGMA user_version').get().user_version);
  } finally { copy.close(); }
});

test('a second backup the same day keeps the first (returns null)', () => {
  const file = path.join(t.dir, 'backups', `memorial-${today()}.db`);
  t.app.ops.backup();
  const before = fs.statSync(file).mtimeMs;
  assert.equal(t.app.ops.backup(), null);
  assert.equal(fs.statSync(file).mtimeMs, before);
});

test('old backups are pruned (newest 14 kept)', async () => {
  const env = await boot();
  try {
    const dir = path.join(env.dir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    for (let d = 1; d <= 20; d++) fs.writeFileSync(path.join(dir, `memorial-2020-01-${String(d).padStart(2, '0')}.db`), 'x');
    env.app.ops.backup();
    const left = fs.readdirSync(dir).filter(f => /^memorial-.*\.db$/.test(f)).sort();
    assert.equal(left.length, 14);
    assert.ok(left.includes(`memorial-${today()}.db`));
    assert.ok(!left.includes('memorial-2020-01-01.db'));
  } finally { await env.close(); }
});

test('/api/backup/manifest: 401 without a token or with a bad one', async () => {
  assert.equal((await t.request('GET', '/api/backup/manifest')).status, 401);
  assert.equal((await t.request('GET', '/api/backup/manifest', { headers: bearer('rmb_wrong') })).status, 401);
  assert.equal((await t.request('GET', '/api/backup/manifest', { headers: { Authorization: 'Basic abc' } })).status, 401);
  // a moderator session is not a backup token
  assert.equal((await t.request('GET', '/api/backup/manifest', { cookie: t.modCookie() })).status, 401);
});

test('/api/backup/manifest with a token lists every media file with its sha256 and the latest db', async () => {
  t.app.ops.backup();
  const r = await t.request('GET', '/api/backup/manifest', { headers: bearer(token) });
  assert.equal(r.status, 200);
  assert.equal(r.json.media.length, 2);
  for (const e of [pub, fam]) {
    const row = r.json.media.find(x => x.id === e.mediaId);
    assert.ok(row, 'media listed');
    assert.match(row.sha256, /^[0-9a-f]{64}$/);
    assert.equal(row.kind, 'photo');
    assert.equal(row.url, '/api/backup/media/' + e.mediaId);
    assert.equal(row.entry_id, e.id);
    // the listed hash is the hash of the stored original
    const orig = fs.readFileSync(t.app.media.originalOf(t.app.media.get(e.mediaId)));
    assert.equal(crypto.createHash('sha256').update(orig).digest('hex'), row.sha256);
  }
  assert.equal(r.json.db.file, `memorial-${today()}.db`);
  assert.equal(r.json.db.url, `/api/backup/db/memorial-${today()}.db`);
  assert.ok(r.json.db.bytes > 0);
});

test('backup downloads: db and originals need the token; bad names are refused', async () => {
  t.app.ops.backup();
  const dbUrl = `/api/backup/db/memorial-${today()}.db`;
  assert.equal((await t.request('GET', dbUrl)).status, 401);
  const db = await t.request('GET', dbUrl, { headers: bearer(token) });
  assert.equal(db.status, 200);
  assert.equal(db.buf.subarray(0, 15).toString(), 'SQLite format 3');
  assert.equal((await t.request('GET', '/api/backup/db/memorial-2001-01-01.db', { headers: bearer(token) })).status, 404);
  assert.equal((await t.request('GET', '/api/backup/db/..%2Fmemorial.db', { headers: bearer(token) })).status, 404);
  assert.equal((await t.request('GET', '/api/backup/db/memorial.db', { headers: bearer(token) })).status, 404);

  assert.equal((await t.request('GET', '/api/backup/media/' + fam.mediaId)).status, 401);
  const m = await t.request('GET', '/api/backup/media/' + fam.mediaId, { headers: bearer(token) });
  assert.equal(m.status, 200);
  assert.ok(m.buf.equals(fs.readFileSync(t.app.media.originalOf(t.app.media.get(fam.mediaId)))));
  assert.equal((await t.request('GET', '/api/backup/media/nonexistent', { headers: bearer(token) })).status, 404);
});

test('a revoked backup token stops working', async () => {
  const tok = t.app.auth.newBackupToken('temp', OWNER);
  assert.equal((await t.request('GET', '/api/backup/manifest', { headers: bearer(tok) })).status, 200);
  const id = t.app.auth.listTokens().find(x => x.label === 'temp').id;
  const r = await t.api('POST', `/admin/api/tokens/${id}/revoke`, { cookie: t.modCookie() });
  assert.equal(r.status, 200);
  assert.equal((await t.request('GET', '/api/backup/manifest', { headers: bearer(tok) })).status, 401);
});

test('POST /admin/api/backup-now is an admin action', async () => {
  assert.equal((await t.api('POST', '/admin/api/backup-now')).status, 401);
  const r = await t.api('POST', '/admin/api/backup-now', { cookie: t.modCookie() });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.last.file, `memorial-${today()}.db`);
  t.app.auth.invite('bk-mod@example.test', 'Bk', 'moderator', OWNER);
  assert.equal((await t.api('POST', '/admin/api/backup-now', { cookie: t.modCookie('bk-mod@example.test') })).status, 403);
});
