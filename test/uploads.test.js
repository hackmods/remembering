'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { boot, jpeg, H } = require('./helpers');

let t;
before(async () => { t = await boot(); });
after(async () => { await t.close(); });
beforeEach(() => H.resetLimits());

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
// A signed-in-nowhere visitor: a draft and its headers.
async function newDraft(env) {
  env = env || t;
  const r = await env.api('POST', '/api/drafts');
  assert.equal(r.status, 200);
  assert.ok(r.json.id && r.json.token && r.json.ts);
  return Object.assign({}, r.json, { headers: { 'X-Draft': r.json.id, 'X-Draft-Token': r.json.token } });
}
async function startUpload(d, file, env) {
  env = env || t;
  return env.api('POST', '/api/uploads', { headers: d.headers, body: file });
}
async function put(d, id, offset, chunk, extra, env) {
  env = env || t;
  return env.api('PUT', `/api/uploads/${id}?offset=${offset}`, {
    headers: Object.assign({ 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha(chunk) }, d.headers, extra || {}),
    body: chunk
  });
}

test('POST /api/drafts needs the X-Memorial header', async () => {
  const r = await t.request('POST', '/api/drafts');
  assert.equal(r.status, 403);
});

test('upload a photo in two chunks, resume, complete, and it gets processed', async () => {
  const d = await newDraft();
  const buf = await jpeg(1200, 900, '#3a7');
  const s = await startUpload(d, { name: 'beach.jpg', size: buf.length, type: 'image/jpeg' });
  assert.equal(s.status, 200, s.text);
  assert.equal(s.json.offset, 0);
  assert.ok(s.json.id);
  const id = s.json.id;

  const cut = Math.floor(buf.length / 2);
  const a = buf.subarray(0, cut), b = buf.subarray(cut);

  const p1 = await put(d, id, 0, a);
  assert.equal(p1.status, 200, p1.text);
  assert.equal(p1.json.offset, a.length);

  // wrong offset -> 409 with the real offset
  const wrong = await put(d, id, 0, a);
  assert.equal(wrong.status, 409);
  assert.equal(wrong.json.offset, a.length);
  const ahead = await put(d, id, a.length + 10, b);
  assert.equal(ahead.status, 409);
  assert.equal(ahead.json.offset, a.length);

  // wrong sha -> 422, nothing written
  const bad = await put(d, id, a.length, b, { 'X-Chunk-SHA256': '0'.repeat(64) });
  assert.equal(bad.status, 422);
  assert.equal(bad.json.offset, a.length);

  // resume: where are we?
  const st = await t.api('GET', '/api/uploads/' + id, { headers: d.headers });
  assert.equal(st.status, 200);
  assert.equal(st.json.offset, a.length);
  assert.equal(st.json.size, buf.length);
  assert.equal(st.json.done, false);

  // completing early is refused with the real offset
  const early = await t.api('POST', `/api/uploads/${id}/complete`, { headers: d.headers });
  assert.equal(early.status, 409);
  assert.equal(early.json.offset, a.length);

  const p2 = await put(d, id, a.length, b);
  assert.equal(p2.status, 200);
  assert.equal(p2.json.offset, buf.length);

  const done = await t.api('POST', `/api/uploads/${id}/complete`, { headers: d.headers });
  assert.equal(done.status, 200, done.text);
  assert.ok(done.json.media.id);
  assert.equal(done.json.media.kind, 'photo');
  assert.equal(done.json.media.status, 'processing');

  // completing again is idempotent
  const again = await t.api('POST', `/api/uploads/${id}/complete`, { headers: d.headers });
  assert.equal(again.status, 200);
  assert.equal(again.json.media.id, done.json.media.id);

  // the original is stored byte for byte, with the right hash
  const m = t.app.media.get(done.json.media.id);
  assert.equal(m.sha256, sha(buf));
  assert.ok(fs.readFileSync(t.app.media.originalOf(m)).equals(buf));

  // run the job queue for the fast lane: the media job processes it
  await t.app.jobs.drain(['fast']);
  const after = t.app.media.get(m.id);
  assert.equal(after.status, 'ready', after.error);
  assert.equal(after.w, 1200);

  // the draft can see its own thumbnail while the memory is unsaved; strangers can't
  const thumb = await t.request('GET', `/media/${m.id}/480.jpg`, { headers: d.headers });
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers.get('cache-control'), /private/);
  assert.equal((await t.request('GET', `/media/${m.id}/480.jpg`)).status, 404);

  // media-status
  const ms = await t.api('POST', '/api/media-status', { body: { ids: [m.id], draft: d.id, draftToken: d.token } });
  assert.equal(ms.json.media[m.id].status, 'ready');
  assert.equal(ms.json.media[m.id].thumb, `/media/${m.id}/480.jpg`);
  const msStranger = await t.api('POST', '/api/media-status', { body: { ids: [m.id] } });
  assert.equal(msStranger.json.media[m.id], undefined);
});

test('a file that is not an image (random bytes named x.jpg) is refused with 415 at complete', async () => {
  const d = await newDraft();
  const junk = crypto.randomBytes(4000);
  junk[0] = 0x00; // make sure it can't look like jpeg/png/etc.
  junk[1] = 0x01;
  const s = await startUpload(d, { name: 'x.jpg', size: junk.length, type: 'image/jpeg' });
  assert.equal(s.status, 200);
  assert.equal((await put(d, s.json.id, 0, junk)).status, 200);
  const c = await t.api('POST', `/api/uploads/${s.json.id}/complete`, { headers: d.headers });
  assert.equal(c.status, 415);
  assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM media WHERE draft_id = ?').get(d.id).n, 0);
  assert.equal(fs.existsSync(path.join(t.dir, 'tmp', 'uploads', s.json.id + '.part')), false, 'junk removed');
});

test('start refuses empty, unsupported types, and photos over the size limit', async () => {
  const d = await newDraft();
  assert.equal((await startUpload(d, { name: 'a.jpg', size: 0, type: 'image/jpeg' })).status, 400);
  assert.equal((await startUpload(d, { name: 'a.jpg', size: 'abc', type: 'image/jpeg' })).status, 400);
  assert.equal((await startUpload(d, { name: 'notes.pdf', size: 1000, type: 'application/pdf' })).status, 415);
  const big = await startUpload(d, { name: 'huge.jpg', size: 51 * 1024 * 1024, type: 'image/jpeg' });
  assert.equal(big.status, 413);
  assert.match(big.json.error, /50 MB/);
  // exactly at the limit is fine
  assert.equal((await startUpload(d, { name: 'edge.jpg', size: 50 * 1024 * 1024, type: 'image/jpeg' })).status, 200);
});

test('uploads need a valid draft token; another draft cannot touch an upload', async () => {
  const a = await newDraft(), b = await newDraft();
  const buf = await jpeg(300, 200);
  const none = await t.api('POST', '/api/uploads', { body: { name: 'a.jpg', size: buf.length, type: 'image/jpeg' } });
  assert.equal(none.status, 403);
  const badTok = await t.api('POST', '/api/uploads', { headers: { 'X-Draft': a.id, 'X-Draft-Token': 'wrong' }, body: { name: 'a.jpg', size: buf.length, type: 'image/jpeg' } });
  assert.equal(badTok.status, 403);

  const s = await startUpload(a, { name: 'a.jpg', size: buf.length, type: 'image/jpeg' });
  const id = s.json.id;
  // b (valid, but not the owner) is refused everywhere
  const g = await t.api('GET', '/api/uploads/' + id, { headers: b.headers });
  assert.ok([403, 404].includes(g.status), 'GET ' + g.status);
  const p = await put(b, id, 0, buf);
  assert.ok([403, 404].includes(p.status), 'PUT ' + p.status);
  const c = await t.api('POST', `/api/uploads/${id}/complete`, { headers: b.headers });
  assert.ok([403, 404].includes(c.status), 'complete ' + c.status);
  const del = await t.api('DELETE', '/api/uploads/' + id, { headers: b.headers });
  assert.equal(del.json && del.json.ok, false);
  // the real owner is unaffected
  assert.equal((await put(a, id, 0, buf)).status, 200);
});

test('cancelling an upload removes its partial file', async () => {
  const d = await newDraft();
  const s = await startUpload(d, { name: 'a.jpg', size: 5000, type: 'image/jpeg' });
  const part = path.join(t.dir, 'tmp', 'uploads', s.json.id + '.part');
  assert.ok(fs.existsSync(part));
  const del = await t.api('DELETE', '/api/uploads/' + s.json.id, { headers: d.headers });
  assert.equal(del.json.ok, true);
  assert.equal(fs.existsSync(part), false);
});

test('disk reservation: not enough free space gives 507 with diskFull', async () => {
  const small = await boot({ diskFree: () => 1024 });
  try {
    const d = await newDraft(small);
    const r = await startUpload(d, { name: 'a.jpg', size: 2048, type: 'image/jpeg' }, small);
    assert.equal(r.status, 507);
    assert.equal(r.json.diskFull, true);
  } finally { await small.close(); }
});

test('disk reservation counts uploads already in progress', async () => {
  const GB = 1024 ** 3;
  const env = await boot({ diskFree: () => 5 * GB + 40 * 1024 * 1024 }); // reserve is 5 GB: 40 MB of headroom
  try {
    const d = await newDraft(env);
    const one = await startUpload(d, { name: 'a.jpg', size: 30 * 1024 * 1024, type: 'image/jpeg' }, env);
    assert.equal(one.status, 200);
    const two = await startUpload(d, { name: 'b.jpg', size: 30 * 1024 * 1024, type: 'image/jpeg' }, env);
    assert.equal(two.status, 507, 'the first upload has reserved its space');
    assert.equal(two.json.diskFull, true);
  } finally { await env.close(); }
});

test('submitting the memory: with a photo requires the rights box', async () => {
  const d = await newDraft();
  const buf = await jpeg(800, 600);
  const s = await startUpload(d, { name: 'p.jpg', size: buf.length, type: 'image/jpeg' });
  await put(d, s.json.id, 0, buf);
  const c = await t.api('POST', `/api/uploads/${s.json.id}/complete`, { headers: d.headers });
  assert.equal(c.status, 200);

  const norights = await t.api('POST', '/api/entries', { body: { draft: d.id, draftToken: d.token, ts: d.ts, name: 'Gus', relationship: 'friend', body: 'x' } });
  assert.equal(norights.status, 400);
  assert.match(norights.json.error, /rights/i);
  assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, 0);

  const ok = await t.api('POST', '/api/entries', { body: { draft: d.id, draftToken: d.token, ts: d.ts, name: 'Gus', relationship: 'friend', body: 'x', rights: true } });
  assert.equal(ok.status, 200, ok.text);
  assert.match(ok.json.manage, /^\/my\/[\w-]{20,}$/);
  const e = t.app.entries.get(ok.json.id, 'admin');
  assert.equal(e.status, 'pending');
  assert.equal(e.media.length, 1);
  assert.equal(e.media[0].id, c.json.media.id);
  // sent under 2.5 s after the form loaded: flagged, but accepted
  assert.match(e.flag || '', /very fast/);
  assert.equal(e.consent_rights, 1);

  // the draft is used up
  const dup = await t.api('POST', '/api/entries', { body: { draft: d.id, draftToken: d.token, ts: d.ts, name: 'Gus', relationship: 'friend', body: 'again', rights: true } });
  assert.equal(dup.status, 409);
});

test('a slow human (form open over 2.5 s) is not flagged', async () => {
  let clock = Date.now();
  const env = await boot({ now: () => clock });
  try {
    const d = await newDraft(env);
    clock += 10000;
    const r = await env.api('POST', '/api/entries', { body: { draft: d.id, draftToken: d.token, ts: d.ts, name: 'Slow', relationship: 'friend', body: 'hello' } });
    assert.equal(r.status, 200, r.text);
    assert.equal(env.app.entries.get(r.json.id, 'admin').flag, null);
  } finally { await env.close(); }
});

test('submit validates: missing name / relationship / empty memory / bad draft', async () => {
  const d = await newDraft();
  const base = { draft: d.id, draftToken: d.token, ts: d.ts };
  assert.equal((await t.api('POST', '/api/entries', { body: Object.assign({ relationship: 'friend', body: 'x' }, base) })).status, 400);
  assert.equal((await t.api('POST', '/api/entries', { body: Object.assign({ name: 'A', body: 'x' }, base) })).status, 400);
  assert.equal((await t.api('POST', '/api/entries', { body: Object.assign({ name: 'A', relationship: 'friend' }, base) })).status, 400);
  assert.equal((await t.api('POST', '/api/entries', { body: { draft: d.id, draftToken: 'bad', ts: d.ts, name: 'A', relationship: 'friend', body: 'x' } })).status, 400);
  assert.equal((await t.api('POST', '/api/entries', { body: { name: 'A', relationship: 'friend', body: 'x' } })).status, 400);
  assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM entries WHERE name = ?').get('A').n, 0);
});

test('the honeypot field answers 200 { bot: true } and saves nothing', async () => {
  const d = await newDraft();
  const before = t.app.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n;
  const r = await t.api('POST', '/api/entries', { body: { draft: d.id, draftToken: d.token, ts: d.ts, name: 'Spammer', relationship: 'friend', body: 'buy', rights: true, website: 'spam' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.bot, true);
  assert.equal(t.app.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, before);
  assert.equal(t.app.db.prepare('SELECT entry_id FROM drafts WHERE id = ?').get(d.id).entry_id, null);
});

test('pasting many links flags the memory', async () => {
  const d = await newDraft();
  const body = 'a https://a.example b https://b.example c https://c.example d https://d.example';
  const r = await t.api('POST', '/api/entries', { body: { draft: d.id, draftToken: d.token, ts: d.ts, name: 'Linky', relationship: 'community', body } });
  assert.equal(r.status, 200, r.text);
  assert.match(t.app.entries.get(r.json.id, 'admin').flag, /4 links/);
});
