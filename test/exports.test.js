'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { boot, makeEntry, readZip, H, OWNER } = require('./helpers');

let t;
const S = {};
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

before(async () => {
  t = await boot();
  S.pub = await makeEntry(t.app, { name: 'Public Pam', body: 'Public memory body PUBBODY', email: 'pam-private@example.test' }, { photo: true, approve: true });
  S.fam = await makeEntry(t.app, { name: 'Family Fay', body: 'Family memory body FAMBODY', visibility: 'family', email: 'fay-private@example.test' }, { photo: true, approve: true });
  S.pending = await makeEntry(t.app, { name: 'Pending Pete', body: 'Pending memory body PENDBODY' });
});
after(async () => { await t.close(); });
beforeEach(() => H.resetLimits());

async function build(kind, edition) {
  const x = t.app.exports.create(kind, edition, OWNER);
  assert.equal(x.status, 'queued');
  await t.app.jobs.drain(['export']);
  const done = t.app.exports.get(x.id);
  assert.equal(done.status, 'done', done.error);
  assert.ok(done.files.length >= 1);
  return done;
}
const zipOf = x => readZip(path.join(t.dir, 'exports', x.id, x.files[0].name));

test('public archive: BagIt structure, viewer, data and a verifiable manifest', async () => {
  const x = await build('archive', 'public');
  assert.equal(x.edition, 'public');
  assert.equal(x.files.length, 1);
  assert.match(x.files[0].name, /^nell-hartwood-archive-public-\d{4}-\d{2}-\d{2}\.zip$/);
  assert.ok(x.files[0].bytes > 1000);
  const z = zipOf(x);
  const root = z.names[0].split('/')[0];
  for (const f of ['bagit.txt', 'manifest-sha256.txt', 'tagmanifest-sha256.txt', 'bag-info.txt', 'data/index.html', 'data/entries.js', 'data/entries.json', 'data/entries.csv', 'data/README.txt']) {
    assert.ok(z.names.includes(`${root}/${f}`), 'missing ' + f + ' in ' + z.names.join(', '));
  }
  assert.match(z.read(z.find('/bagit.txt')).toString(), /BagIt-Version: 1\.0/);

  // every payload file's sha256 in the manifest is right, and every data/ file is listed
  const manifest = z.read(z.find('/manifest-sha256.txt')).toString().trim().split('\n').map(l => l.split(/ {2}/));
  const listed = new Set();
  for (const [hash, rel] of manifest) {
    const e = z.entries.find(en => en.name === `${root}/${rel}`);
    assert.ok(e, 'manifest lists a file that is not in the zip: ' + rel);
    assert.equal(crypto.createHash('sha256').update(z.read(e)).digest('hex'), hash, rel);
    listed.add(e.name);
  }
  for (const e of z.entries) if (e.name.startsWith(root + '/data/')) assert.ok(listed.has(e.name), 'not in manifest: ' + e.name);

  // the public memory and its photo are in; the photo is a real image
  const data = JSON.parse(z.read(z.find('/data/entries.json')).toString());
  assert.equal(data.edition, 'public');
  const ids = data.memories.map(m => m.id);
  assert.deepEqual(ids, [S.pub.id]);
  const mem = data.memories[0];
  assert.equal(mem.files.length, 1);
  assert.equal(mem.files[0].kind, 'photo');
  assert.ok(z.names.includes(`${root}/data/${mem.files[0].file}`));
});

test('public archive leaks no family-only memory, pending memory or email address', async () => {
  const x = await build('archive', 'public');
  const z = zipOf(x);
  const textual = z.entries.filter(e => /\.(json|js|csv|txt|html)$/.test(e.name));
  assert.ok(textual.length >= 6);
  for (const e of textual) {
    const s = z.read(e).toString('utf8');
    assert.ok(!s.includes(S.fam.id), `${e.name} mentions the family-only memory id`);
    assert.ok(!s.includes('FAMBODY'), `${e.name} has family text`);
    assert.ok(!s.includes('Family Fay'), `${e.name} names the family contributor`);
    assert.ok(!s.includes(S.pending.id) && !s.includes('PENDBODY'), `${e.name} has pending text`);
    assert.ok(!/pam-private|fay-private/.test(s), `${e.name} has an email address`);
  }
  const json = z.read(z.find('/data/entries.json')).toString();
  assert.ok(!EMAIL_RE.test(json), 'entries.json must not contain any email address: ' + (EMAIL_RE.exec(json) || [])[0]);
  const js = z.read(z.find('/data/entries.js')).toString();
  assert.ok(!js.includes(S.fam.id));
  const csv = z.read(z.find('/data/entries.csv')).toString();
  assert.ok(!csv.includes(S.fam.id) && !/pam-private/.test(csv));
  // no family photo file either: the zip holds exactly one photo (+ its viewer copy)
  assert.ok(!z.names.some(n => n.includes(S.fam.id)), 'family folder in the public zip');
});

test('family archive includes the family-only memory, still without emails', async () => {
  const x = await build('archive', 'family');
  const z = zipOf(x);
  const data = JSON.parse(z.read(z.find('/data/entries.json')).toString());
  assert.equal(data.edition, 'family');
  assert.deepEqual(data.memories.map(m => m.id).sort(), [S.pub.id, S.fam.id].sort());
  assert.ok(!data.memories.some(m => m.id === S.pending.id));
  assert.ok(!EMAIL_RE.test(JSON.stringify(data)));
  assert.ok(!/pam-private|fay-private/.test(z.read(z.find('/data/entries.csv')).toString()));
});

test('EPUB: mimetype is the first entry and stored, and the book has the public memory only', async () => {
  t.app.settings.set('glass_enabled', true);
  t.app.db.prepare("INSERT INTO counters (key, value) VALUES ('glasses', 412) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  const x = await build('epub', 'public');
  assert.match(x.files[0].name, /\.epub$/);
  const file = path.join(t.dir, 'exports', x.id, x.files[0].name);
  const b = fs.readFileSync(file);
  assert.equal(b.readUInt32LE(0), 0x04034b50, 'local file header');
  assert.equal(b.readUInt16LE(8), 0, 'mimetype is stored (method 0), not deflated');
  assert.equal(b.readUInt16LE(26), 8, 'name length');
  assert.equal(b.readUInt16LE(28), 0, 'no extra field on the first entry');
  assert.equal(b.toString('latin1', 30, 38), 'mimetype');
  assert.equal(b.toString('latin1', 38, 38 + 20), 'application/epub+zip');

  const z = readZip(file);
  assert.equal(z.names[0], 'mimetype');
  assert.ok(z.names.includes('META-INF/container.xml'));
  assert.ok(z.names.includes('OEBPS/content.opf'));
  const all = z.entries.filter(e => /\.(xhtml|opf|ncx)$/.test(e.name)).map(e => z.read(e).toString()).join('\n');
  assert.ok(all.includes('PUBBODY'), 'public memory in the book');
  assert.ok(all.includes('412 people raised a glass to Nell on the site.'), 'the glass total is on the last page');
  assert.ok(!all.includes('FAMBODY') && !all.includes('Family Fay'), 'no family-only text in the public book');
  assert.ok(!all.includes('PENDBODY'));
  assert.ok(!/pam-private|fay-private/.test(all));
  assert.ok(z.names.some(n => /^OEBPS\/images\/.+\.jpg$/.test(n)), 'photo included');
});

test('family EPUB includes the family-only memory', async () => {
  const x = await build('epub', 'family');
  const z = readZip(path.join(t.dir, 'exports', x.id, x.files[0].name));
  const all = z.entries.filter(e => /\.xhtml$/.test(e.name)).map(e => z.read(e).toString()).join('\n');
  assert.ok(all.includes('FAMBODY'));
  assert.ok(all.includes('PUBBODY'));
});

test('originals export contains the originals with private data (owner only)', async () => {
  const x = await build('originals', 'public');
  assert.equal(x.edition, 'all');
  const z = zipOf(x);
  assert.ok(z.names.some(n => n.endsWith('/memories.csv')));
  assert.equal(z.names.filter(n => /\/\d\d-photo\.jpg$/.test(n)).length, 2);
  const csv = z.read(z.find('/memories.csv')).toString();
  assert.ok(csv.includes('pam-private@example.test'), 'owner CSV has emails');
  const orig = z.entries.find(e => /-photo\.jpg$/.test(e.name));
  const m = t.app.media.get(S.pub.mediaId), f = t.app.media.get(S.fam.mediaId);
  const bytes = z.read(orig);
  assert.ok([m, f].some(mm => fs.readFileSync(t.app.media.originalOf(mm)).equals(bytes)), 'byte-identical original');
});

test('only owners may export originals; any moderator may export the rest', async () => {
  t.app.auth.invite('mod-x@example.test', 'Mod X', 'moderator', OWNER);
  const mod = t.modCookie('mod-x@example.test'), owner = t.modCookie(OWNER);
  assert.equal((await t.api('POST', '/admin/api/exports', { cookie: mod, body: { kind: 'originals' } })).status, 403);
  assert.equal(t.app.db.prepare("SELECT COUNT(*) AS n FROM exports WHERE created_by = 'mod-x@example.test'").get().n, 0);
  assert.equal((await t.api('POST', '/admin/api/exports', { cookie: t.modCookie('mod-x@example.test'), body: { kind: 'bogus' } })).status, 400);
  assert.equal((await t.api('POST', '/admin/api/exports', { body: { kind: 'archive' } })).status, 401);
  const ok = await t.api('POST', '/admin/api/exports', { cookie: mod, body: { kind: 'epub', edition: 'public' } });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.export.id);
  const own = await t.api('POST', '/admin/api/exports', { cookie: owner, body: { kind: 'originals' } });
  assert.equal(own.status, 200);
  await t.app.jobs.drain(['export']);
  assert.equal(t.logs.errors.length, 0, t.logs.errors.join('\n'));
});

test('downloads need a moderator, honour Range, and originals stay owner-only', async () => {
  const x = await build('archive', 'public');
  const name = x.files[0].name;
  assert.equal((await t.request('GET', `/admin/exports/${x.id}/${name}`)).status, 302, 'anonymous is sent to login');
  const mod = 'mod-dl@example.test';
  t.app.auth.invite(mod, 'DL', 'moderator', OWNER);
  const cookie = t.modCookie(mod);
  const full = await t.request('GET', `/admin/exports/${x.id}/${name}`, { cookie });
  assert.equal(full.status, 200);
  assert.equal(full.buf.length, x.files[0].bytes);
  assert.match(full.headers.get('content-disposition'), /attachment/);
  const part = await t.request('GET', `/admin/exports/${x.id}/${name}`, { cookie, headers: { Range: 'bytes=0-99' } });
  assert.equal(part.status, 206);
  assert.equal(part.buf.length, 100);
  assert.equal(part.headers.get('content-range'), `bytes 0-99/${x.files[0].bytes}`);
  // a file name that isn't in the export is not served; nor path tricks
  assert.equal((await t.request('GET', `/admin/exports/${x.id}/nope.zip`, { cookie })).status, 404);
  assert.equal((await t.request('GET', `/admin/exports/${x.id}/..%2Fmemorial.db`, { cookie })).status, 404);

  const orig = await build('originals', 'all');
  const oname = orig.files[0].name;
  assert.equal((await t.request('GET', `/admin/exports/${orig.id}/${oname}`, { cookie })).status, 404, 'non-owner cannot fetch originals');
  assert.equal((await t.request('GET', `/admin/exports/${orig.id}/${oname}`, { cookie: t.modCookie(OWNER) })).status, 200);
});

test('a second create while one is queued returns the same export; old builds are pruned to two', async () => {
  const a = t.app.exports.create('epub', 'family', OWNER);
  const b = t.app.exports.create('epub', 'family', OWNER);
  assert.equal(a.id, b.id);
  await t.app.jobs.drain(['export']);
  for (let i = 0; i < 3; i++) { t.app.exports.create('epub', 'family', OWNER); await t.app.jobs.drain(['export']); }
  const done = t.app.db.prepare("SELECT id FROM exports WHERE kind = 'epub' AND edition = 'family' AND status = 'done'").all();
  assert.equal(done.length, 2);
  assert.throws(() => t.app.exports.create('nonsense', 'public', OWNER), e => e.status === 400);
});
