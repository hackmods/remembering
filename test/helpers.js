'use strict';
// Shared test plumbing: boots the app in-process on a random port with a temp data dir.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const sharp = require('sharp');

const createApp = require('../lib/app');
const H = require('../lib/http');

const OWNER = 'owner@example.test';
// The person most tests are about. boot({ fresh: true }) leaves the site as it is before /admin/setup.
const PERSON = { display_name: 'Nell Hartwood', full_name: 'Eleanor Hartwood', short_name: '', pronouns: 'she', born: '1948-03-14', died: '2024-10-02', setup_done: true };

async function boot(opts) {
  opts = opts || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remembering-'));
  const mails = [];
  const logs = { errors: [] };
  const log = { log() {}, warn() {}, error(...a) { logs.errors.push(a.join(' ')); } };
  const app = createApp({
    dataDir: dir,
    env: Object.assign({ ADMIN_EMAILS: OWNER, NODE_ENV: 'test' }, opts.env || {}),
    log,
    outbox: opts.outbox === undefined ? (m => mails.push(m)) : opts.outbox,
    diskFree: opts.diskFree || (() => 1e13),
    now: opts.now
  });
  if (!opts.fresh) for (const [k, v] of Object.entries(PERSON)) app.settings.set(k, v);
  const server = http.createServer((q, s) => app.handler(q, s));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  H.resetLimits();

  // request(method, path, { body, headers, cookie })
  // body: object -> JSON, string/Buffer -> sent as-is (set content-type in headers).
  async function request(method, p, o) {
    o = o || {};
    const headers = Object.assign({}, o.headers || {});
    let body;
    if (o.body !== undefined && o.body !== null) {
      if (Buffer.isBuffer(o.body) || typeof o.body === 'string') body = o.body;
      else { body = JSON.stringify(o.body); if (!headers['Content-Type']) headers['Content-Type'] = 'application/json'; }
    }
    if (o.cookie) headers.Cookie = o.cookie;
    if (o.api && method !== 'GET') headers['X-Memorial'] = '1';
    const res = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    const buf = Buffer.from(await res.arrayBuffer());
    const text = buf.toString('utf8');
    let json = null;
    if ((res.headers.get('content-type') || '').includes('json')) { try { json = JSON.parse(text); } catch (e) {} }
    return { status: res.status, headers: res.headers, text, json, buf };
  }
  // JSON API call with the required header.
  const api = (method, p, o) => request(method, p, Object.assign({ api: true }, o || {}));

  function modCookie(email) {
    const s = app.auth.startSession(email || OWNER);
    if (!s) throw new Error('no session for ' + email);
    return 'mod=' + s.token;
  }

  async function close() {
    await new Promise(r => { server.close(r); if (server.closeAllConnections) server.closeAllConnections(); });
    try { app.close(); } catch (e) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }

  return { app, base, dir, mails, logs, request, api, modCookie, close };
}

function jpeg(w, h, color) {
  return sharp({ create: { width: w || 1200, height: h || 900, channels: 3, background: color || '#a33' } }).jpeg().toBuffer();
}

// Make a draft straight in the DB (what scripts/seed-dev.js does). Returns the draft row.
function makeDraft(app) {
  const { longId, hashToken, token } = require('../lib/content');
  const id = longId();
  app.db.prepare('INSERT INTO drafts (id, token_hash, created_at) VALUES (?, ?, ?)').run(id, hashToken(token()), Date.now());
  return app.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id);
}

// Adopt a jpeg into a draft and process it. Returns the media id.
async function addPhotoToDraft(app, draft, buf) {
  const { longId } = require('../lib/content');
  buf = buf || await jpeg();
  const tmp = path.join(app.dataDir, 'tmp', 'seed-' + longId() + '.jpg');
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, buf);
  const id = longId();
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  app.media.adopt({ id, file: tmp, sniffed: { family: 'image', kind: 'photo', ext: 'jpg', mime: 'image/jpeg' },
    upload: { name: 'photo.jpg', size: buf.length, source: 'upload' }, sha256: sha, owner: { draft_id: draft.id, purpose: 'entry' } });
  await app.media.process(id);
  return id;
}

// Create a memory directly. opts: { photo: bool|Buffer, approve: bool, actor }
// Returns { id, entry, manageToken, mediaId }.
async function makeEntry(app, fields, opts) {
  opts = opts || {};
  const draft = makeDraft(app);
  let mediaId = null;
  if (opts.photo) mediaId = await addPhotoToDraft(app, draft, Buffer.isBuffer(opts.photo) ? opts.photo : undefined);
  const out = app.entries.create(Object.assign({ name: 'Test Person', relationship: 'friend', body: 'A memory body', rights: true }, fields),
    { draft, ipHash: 'x' });
  if (opts.approve) app.entries.moderate(out.entry.id, 'approve', OWNER);
  return { id: out.entry.id, entry: out.entry, manageToken: out.manageToken, mediaId };
}

const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };
const form = o => new URLSearchParams(o).toString();

// ---- a tiny zip reader (central directory), enough for the export tests ----
function readZip(file) {
  const b = fs.readFileSync(file);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 70000); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('no end of central directory');
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central header');
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24);
    const nlen = b.readUInt16LE(p + 28), elen = b.readUInt16LE(p + 30), clen = b.readUInt16LE(p + 32), lho = b.readUInt32LE(p + 42);
    const name = b.toString('utf8', p + 46, p + 46 + nlen);
    entries.push({ name, method, csize, usize, lho });
    p += 46 + nlen + elen + clen;
  }
  const read = e => {
    const nl = b.readUInt16LE(e.lho + 26), el = b.readUInt16LE(e.lho + 28);
    const data = b.subarray(e.lho + 30 + nl + el, e.lho + 30 + nl + el + e.csize);
    return e.method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data);
  };
  return { entries, names: entries.map(e => e.name), read, buf: b,
    find: suffix => entries.find(e => e.name.endsWith(suffix)) };
}

module.exports = { PERSON, boot, jpeg, makeDraft, addPhotoToDraft, makeEntry, readZip, OWNER, FORM, form, H, sharp };
