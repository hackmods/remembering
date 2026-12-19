/* ==========================================================================
   Resumable uploads. Our own small protocol, no dependencies:

     POST /api/uploads              { name, size, type, source } + who it's for
                                    -> { id, offset: 0, chunk }  (disk is reserved now)
     GET  /api/uploads/:id          -> { offset, size, done }   (resume after a dropped signal)
     PUT  /api/uploads/:id?offset=n raw bytes, X-Chunk-SHA256: <hex>
                                    -> { offset }
     POST /api/uploads/:id/complete -> { media }

   Who it's for is one of: a draft (the share form, before the memory is
   saved), a memory (its private link), or a moderator (portrait, book PDF,
   adding on someone's behalf). The caller (app.js) works that out and passes
   it in as `owner`.

   - Each chunk carries its own SHA-256, so the browser never hashes a whole
     2 GB video. The server checks each chunk, and builds the whole file's hash
     as chunks arrive (re-reading what's on disk after a restart).
   - One request writes to an upload at a time; an offset that isn't exactly
     the end of what we have gets 409 with the real offset, so the client
     re-syncs instead of corrupting the file.
   - Space is reserved for every upload in progress, so ten people starting
     big videos at once can't fill the disk between them.
   - Uploads nobody has touched for 48 hours are swept.
   ========================================================================== */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { readRaw } = require('./http');
const { longId } = require('./content');

const MB = 1024 * 1024;
const MAX_CHUNK = 8 * MB;
const ABANDON_MS = 48 * 3600000;

function bad(status, msg, extra) { return Object.assign(new Error(msg), { status }, extra || {}); }

const KIND_LIMIT = { photo: 'photoMB', video: 'videoMB', audio: 'audioMB' };

// What a file probably is, from what the browser says. The bytes decide at the end.
function guessKind(type, name) {
  const t = String(type || '').toLowerCase(), ext = path.extname(String(name || '')).toLowerCase();
  if (t.startsWith('image/') || /^\.(jpe?g|png|gif|webp|heic|heif|avif|tiff?)$/.test(ext)) return 'photo';
  if (t.startsWith('audio/') || /^\.(m4a|mp3|wav|aac|ogg|oga|opus|flac|amr|caf)$/.test(ext)) return 'audio';
  if (t.startsWith('video/') || /^\.(mp4|mov|m4v|webm|3gp|avi|mkv)$/.test(ext)) return 'video';
  return '';
}

module.exports = function createUploads({ db, dataDir, settings, media, jobs, now, diskFree }) {
  now = now || Date.now;
  const tmpDir = path.join(dataDir, 'tmp', 'uploads');
  fs.mkdirSync(tmpDir, { recursive: true });
  const partOf = id => path.join(tmpDir, id + '.part');
  const locks = new Set();
  const hashes = new Map();   // id -> { hash, upto }

  function row(id) { return db.prepare('SELECT * FROM uploads WHERE id = ?').get(String(id || '')) || null; }

  function reservedBytes() {
    return db.prepare('SELECT COALESCE(SUM(size - received), 0) AS b FROM uploads WHERE completed_at IS NULL').get().b;
  }

  // The upload belongs to this owner? owner: { draft_id } | { entry_id } | { moderator }
  function owns(up, owner) {
    if (!up || !owner) return false;
    if (owner.moderator) return true;
    if (owner.draft_id && up.draft_id === owner.draft_id) return true;
    if (owner.entry_id && up.entry_id === owner.entry_id) return true;
    return false;
  }

  function start(body, owner) {
    const limits = settings.get('limits');
    const size = Number(body.size);
    const name = String(body.name || 'file').slice(0, 200);
    const type = String(body.type || '').slice(0, 100);
    if (!Number.isSafeInteger(size) || size <= 0) throw bad(400, 'That file looks empty.');
    const kind = guessKind(type, name) || 'video';
    if (owner.purpose === 'bookpdf') {
      if (size > 2048 * MB) throw bad(413, 'That PDF is over 2 GB.');
    } else {
      if (!guessKind(type, name)) throw bad(415, `"${name}" isn't a photo, video or audio file we can use.`);
      const maxMB = limits[KIND_LIMIT[kind]] || 50;
      if (size > maxMB * MB) {
        throw bad(413, kind === 'video'
          ? `That video is ${Math.round(size / MB)} MB, over the ${maxMB >= 1024 ? (maxMB / 1024).toFixed(1).replace(/\.0$/, '') + ' GB' : maxMB + ' MB'} limit. Put it on YouTube, Google Drive or Dropbox and paste the link instead.`
          : `That file is ${Math.round(size / MB)} MB, over the ${maxMB} MB limit for ${kind === 'photo' ? 'photos' : 'audio'}.`, { kind });
      }
      // Per memory: files and total size, counting what's already attached and what's still uploading.
      const key = owner.entry_id ? ['entry_id', owner.entry_id] : owner.draft_id ? ['draft_id', owner.draft_id] : null;
      if (key) {
        const have = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM media WHERE ${key[0]} = ?`).get(key[1]);
        const going = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM uploads WHERE ${key[0]} = ? AND completed_at IS NULL`).get(key[1]);
        if (have.n + going.n >= limits.maxFiles) throw bad(413, `That's the most files one memory can hold (${limits.maxFiles}). Share another memory for the rest.`);
        if (have.b + going.b + size > limits.maxTotalMB * MB) throw bad(413, 'That would put this memory over its size limit. Share another memory for the rest, or use a link.');
      }
    }
    // The disk: keep the reserve free after every upload in progress finishes.
    const free = diskFree();
    if (free != null && free - reservedBytes() - size < limits.reserveGB * 1024 * MB) {
      throw bad(507, 'The site is short of space for big files right now. Please share a link (YouTube, Google Drive, Dropbox) instead, or try again tomorrow.', { diskFull: true });
    }
    const id = longId();
    const t = now();
    db.prepare(`INSERT INTO uploads (id, draft_id, entry_id, name, type, kind, size, received, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`).run(id, owner.draft_id || null, owner.entry_id || null, name, type, kind, size,
      body.source === 'recorder' ? 'recorder' : 'upload', t, t);
    fs.writeFileSync(partOf(id), '');
    return { id, offset: 0, size, chunk: MB, maxChunk: MAX_CHUNK };
  }

  function status(id, owner) {
    const up = row(id);
    if (!owns(up, owner)) throw bad(404, 'That upload is gone. Please add the file again.');
    let onDisk = 0;
    try { onDisk = fs.statSync(partOf(id)).size; } catch (e) {}
    const offset = up.completed_at ? up.size : Math.min(onDisk, up.received);
    return { id, offset, size: up.size, done: !!up.completed_at, media: up.media_id || null };
  }

  async function hashUpTo(id, upto) {
    const h = crypto.createHash('sha256');
    if (upto > 0) {
      await new Promise((resolve, reject) => {
        fs.createReadStream(partOf(id), { start: 0, end: upto - 1 }).on('data', c => h.update(c)).on('error', reject).on('end', resolve);
      });
    }
    const state = { hash: h, upto };
    hashes.set(id, state);
    return state;
  }

  async function putChunk(id, req, offset, owner) {
    const up = row(id);
    if (!owns(up, owner)) throw bad(404, 'That upload is gone. Please add the file again.');
    if (up.completed_at) return { offset: up.size };
    if (locks.has(id)) throw bad(409, 'Busy.', { offset: up.received });
    locks.add(id);
    try {
      let onDisk = 0;
      try { onDisk = fs.statSync(partOf(id)).size; } catch (e) {}
      // A chunk that half-arrived before a crash leaves more on disk than we recorded: cut back to what we know.
      if (onDisk !== up.received) {
        if (onDisk > up.received) await fsp.truncate(partOf(id), up.received);
        else db.prepare('UPDATE uploads SET received = ? WHERE id = ?').run(onDisk, id);
        hashes.delete(id);
      }
      const at = Math.min(onDisk, up.received);
      if (!Number.isSafeInteger(offset) || offset !== at) throw bad(409, 'Out of step.', { offset: at });
      const len = Number(req.headers['content-length']);
      if (Number.isFinite(len) && (len > MAX_CHUNK || at + len > up.size)) throw bad(413, 'That piece is too big.', { offset: at });
      const buf = await readRaw(req, Math.min(MAX_CHUNK, up.size - at));
      if (!buf.length) throw bad(400, 'An empty piece arrived.', { offset: at });
      const want = String(req.headers['x-chunk-sha256'] || '').toLowerCase();
      const got = crypto.createHash('sha256').update(buf).digest('hex');
      if (want && want !== got) throw bad(422, 'A piece arrived damaged; sending it again.', { offset: at });
      let state = hashes.get(id);
      if (!state || state.upto !== at) state = await hashUpTo(id, at);
      await fsp.appendFile(partOf(id), buf);
      state.hash.update(buf);
      state.upto = at + buf.length;
      db.prepare('UPDATE uploads SET received = ?, updated_at = ? WHERE id = ?').run(at + buf.length, now(), id);
      return { offset: at + buf.length };
    } finally {
      locks.delete(id);
    }
  }

  async function complete(id, owner) {
    const up = row(id);
    if (!owns(up, owner)) throw bad(404, 'That upload is gone. Please add the file again.');
    if (up.completed_at && up.media_id) return { media: media.get(up.media_id) };
    if (locks.has(id)) throw bad(409, 'Busy.');
    locks.add(id);
    try {
      const file = partOf(id);
      const size = fs.statSync(file).size;
      if (size !== up.size) throw bad(409, 'Not all of the file has arrived yet.', { offset: Math.min(size, up.received) });
      let state = hashes.get(id);
      if (!state || state.upto !== size) state = await hashUpTo(id, size);
      const sha256 = state.hash.digest('hex');
      hashes.delete(id);
      const head = Buffer.alloc(64);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, head, 0, 64, 0); } finally { fs.closeSync(fd); }
      let sniffed;
      if (owner.purpose === 'bookpdf') {
        if (head.subarray(0, 5).toString('latin1') !== '%PDF-') { fs.rmSync(file, { force: true }); throw bad(415, "That isn't a PDF."); }
        sniffed = { family: 'pdf', kind: 'pdf', ext: 'pdf', mime: 'application/pdf' };
      } else {
        sniffed = media.sniff(head, up.type);
        if (!sniffed) {
          db.prepare('DELETE FROM uploads WHERE id = ?').run(id);
          fs.rmSync(file, { force: true });
          throw bad(415, `"${up.name}" isn't a photo, video or audio file we can read.`);
        }
        if (up.source === 'recorder' && sniffed.family === 'av') sniffed.kind = 'audio';
      }
      // A memory saved while this was uploading: the file goes to the memory, not the draft.
      let entryId = up.entry_id;
      if (!entryId && up.draft_id) {
        const d = db.prepare('SELECT entry_id FROM drafts WHERE id = ?').get(up.draft_id);
        if (d && d.entry_id) entryId = d.entry_id;
      }
      const mediaId = longId();
      const m = media.adopt({ id: mediaId, file, sniffed, upload: up, sha256,
        owner: { entry_id: entryId, draft_id: up.draft_id, purpose: owner.purpose || 'entry' } });
      db.prepare('UPDATE uploads SET completed_at = ?, media_id = ?, entry_id = COALESCE(entry_id, ?), updated_at = ? WHERE id = ?')
        .run(now(), mediaId, entryId, now(), id);
      if (sniffed.kind === 'pdf') {
        db.prepare("UPDATE media SET status = 'ready', variants = '[]' WHERE id = ?").run(mediaId);
      } else {
        jobs.add(media.laneFor(m), 'media', { id: mediaId });
      }
      jobs.add('offsite', 'offsite-media', { id: mediaId }, { dedupe: true });
      return { media: media.get(mediaId) };
    } finally {
      locks.delete(id);
    }
  }

  function cancel(id, owner) {
    const up = row(id);
    if (!owns(up, owner) || up.completed_at) return false;
    db.prepare('DELETE FROM uploads WHERE id = ?').run(id);
    fs.rmSync(partOf(id), { force: true });
    hashes.delete(id);
    return true;
  }

  // Uploads untouched for 48 hours, and drafts abandoned for a week (with their files).
  function sweep() {
    const t = now();
    const stale = db.prepare('SELECT id FROM uploads WHERE completed_at IS NULL AND updated_at < ?').all(t - ABANDON_MS);
    for (const u of stale) { fs.rmSync(partOf(u.id), { force: true }); hashes.delete(u.id); }
    db.prepare('DELETE FROM uploads WHERE completed_at IS NULL AND updated_at < ?').run(t - ABANDON_MS);
    db.prepare('DELETE FROM uploads WHERE completed_at IS NOT NULL AND completed_at < ?').run(t - 30 * 86400000);
    const oldDrafts = db.prepare("SELECT id FROM drafts WHERE entry_id IS NULL AND purpose = 'entry' AND created_at < ?").all(t - 7 * 86400000);
    let files = 0;
    for (const d of oldDrafts) {
      for (const m of db.prepare('SELECT * FROM media WHERE draft_id = ? AND entry_id IS NULL').all(d.id)) {
        media.removeFiles(m);
        db.prepare('DELETE FROM media WHERE id = ?').run(m.id);
        files++;
      }
      db.prepare('DELETE FROM drafts WHERE id = ?').run(d.id);
    }
    return { uploads: stale.length, drafts: oldDrafts.length, files };
  }

  return { start, status, putChunk, complete, cancel, sweep, reservedBytes, guessKind, MAX_CHUNK };
};

module.exports.guessKind = guessKind;
