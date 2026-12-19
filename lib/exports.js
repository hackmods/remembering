/* ==========================================================================
   Exports, built in the background (the export lane) into
   DATA_DIR/exports/<id>/ and downloaded with resumable Range requests.

     originals  every original exactly as uploaded, with its metadata (owner only)
     archive    the preservation package: BagIt, an offline browsable copy,
                location-free archival copies, the data as JSON and CSV
     epub       the ebook
   Each comes in a public or family edition (originals: everything shared).
   Finished exports are kept until someone deletes them, or a newer one of
   the same kind and edition is made (only the newest two are kept).
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const createVolumes = require('./zipstream');
const { longId, slug } = require('./content');

const KINDS = ['originals', 'archive', 'epub'];

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// One row per memory: the spreadsheet people can open anywhere. settings has the words for prompts and relationships.
function entriesCsv(settings, list, opts) {
  opts = opts || {};
  const cols = ['id', 'date', 'name', 'relationship', 'prompt', 'chapter', 'title', 'body', 'year', 'place', 'event', 'link', 'visibility', 'in_book', 'photos', 'videos', 'voice_memos', 'status'];
  if (opts.private) cols.push('email', 'original_text', 'moderator_note');
  const rows = [cols.join(',')];
  for (const e of list) {
    const count = k => (e.media || []).filter(m => m.kind === k).length;
    const row = [e.id, new Date(e.created_at).toISOString().slice(0, 10), e.name, settings.relationship(e.relationship).label, settings.prompt(e.prompt).label,
      e.chapter || e.prompt, e.title || '', e.body, e.year || '', e.place || '', e.event || '', e.link_url || '', e.visibility, e.book ? 'yes' : 'no',
      count('photo'), count('video'), count('audio'), e.status];
    if (opts.private) row.push(e.email || '', e.body_original, e.note || '');
    rows.push(row.map(csvCell).join(','));
  }
  return '﻿' + rows.join('\r\n') + '\r\n';
}

const folderFor = e => `${new Date(e.created_at).toISOString().slice(0, 10)}_${slug(e.name, 30)}_${e.id}`;

module.exports = function createExports({ db, dataDir, entries, media, settings, jobs, siteUrl, now, log }) {
  now = now || Date.now;
  const root = path.join(dataDir, 'exports');
  fs.mkdirSync(root, { recursive: true });
  const csv = (list, opts) => entriesCsv(settings, list, opts);
  const dirOf = id => path.join(root, id);

  function get(id) {
    const r = db.prepare('SELECT * FROM exports WHERE id = ?').get(String(id || ''));
    if (!r) return null;
    return Object.assign(r, { files: r.files ? JSON.parse(r.files) : [], progress: r.progress ? JSON.parse(r.progress) : null });
  }
  function list() { return db.prepare('SELECT id FROM exports ORDER BY created_at DESC LIMIT 30').all().map(r => get(r.id)); }

  function create(kind, edition, by) {
    if (!KINDS.includes(kind)) throw Object.assign(new Error('Unknown export.'), { status: 400 });
    edition = kind === 'originals' ? 'all' : edition === 'family' ? 'family' : 'public';
    const running = db.prepare("SELECT id FROM exports WHERE kind = ? AND edition = ? AND status IN ('queued', 'running')").get(kind, edition);
    if (running) return get(running.id);
    const id = longId();
    db.prepare('INSERT INTO exports (id, kind, edition, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, kind, edition, by, now());
    jobs.add('export', 'export', { id });
    return get(id);
  }

  function progress(id, p) { db.prepare('UPDATE exports SET progress = ? WHERE id = ?').run(JSON.stringify(p), id); }

  function remove(id) {
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    db.prepare('DELETE FROM exports WHERE id = ?').run(id);
  }

  // Only the newest two finished exports of each kind and edition stay: they're big.
  function prune(kind, edition) {
    const old = db.prepare("SELECT id FROM exports WHERE kind = ? AND edition = ? AND status = 'done' ORDER BY created_at DESC LIMIT -1 OFFSET 2").all(kind, edition);
    for (const r of old) remove(r.id);
  }

  function fileFor(id, name) {
    const x = get(id);
    if (!x || x.status !== 'done' || !x.files.some(f => f.name === name)) return null;
    return path.join(dirOf(id), name);
  }

  async function buildOriginals(x) {
    const rows = db.prepare("SELECT * FROM entries WHERE status != 'withdrawn' ORDER BY created_at").all();
    const all = entries.mediaFor(rows.map(r => r.id), 'admin');
    const list = rows.map(r => Object.assign(r, { media: all.get(r.id) || [] }));
    const base = `${settings.fileBase()}-originals-${new Date(now()).toISOString().slice(0, 10)}`;
    const vol = createVolumes(dirOf(x.id), base);
    vol.addBuffer(Buffer.from(csv(list, { private: true })), `${base}/memories.csv`, true);
    vol.addBuffer(Buffer.from(
`These are the ORIGINAL files exactly as people uploaded them, with their metadata
(including any location data the phone recorded). Keep this private.
memories.csv lists every memory, including private emails and the original wording.
Each folder is one memory: date_name_id. Files are numbered in the order shown.
`), `${base}/README.txt`, true);
    let done = 0;
    const total = list.reduce((n, e) => n + e.media.length, 0);
    for (const e of list) {
      const folder = `${base}/${folderFor(e)}`;
      vol.addBuffer(Buffer.from(`${e.name} (${settings.relationship(e.relationship).label})\n${settings.prompt(e.prompt).label}\n${new Date(e.created_at).toString()}\n\n${e.body_original}\n`), `${folder}/memory.txt`, true);
      e.media.forEach((m, i) => {
        const file = media.originalOf(m);
        if (!fs.existsSync(file)) return;
        vol.addFile(file, `${folder}/${String(i + 1).padStart(2, '0')}-${m.kind}.${m.ext}`, m.size);
        if (++done % 20 === 0) progress(x.id, { done, total });
      });
    }
    return vol.end();
  }

  jobs.register('export', async ({ id }) => {
    const x = get(id);
    if (!x) return;
    db.prepare("UPDATE exports SET status = 'running', error = NULL WHERE id = ?").run(id);
    fs.rmSync(dirOf(id), { recursive: true, force: true });
    fs.mkdirSync(dirOf(id), { recursive: true });
    try {
      let files;
      if (x.kind === 'originals') files = await buildOriginals(x);
      else if (x.kind === 'archive') files = await require('./archive')({ entries, media, settings, siteUrl, edition: x.edition, outDir: dirOf(id), now, onProgress: p => progress(id, p), csv, folderFor });
      else if (x.kind === 'epub') files = [await require('./epub')({ entries, media, settings, siteUrl, edition: x.edition, outDir: dirOf(id), now, glasses: require('./glasses').bookTotal(db, settings) })];
      db.prepare("UPDATE exports SET status = 'done', files = ?, finished_at = ?, progress = NULL WHERE id = ?").run(JSON.stringify(files), now(), id);
      prune(x.kind, x.edition);
    } catch (e) {
      log.error('[exports] ' + x.kind + ' failed: ' + (e && e.stack || e));
      db.prepare("UPDATE exports SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(String(e && e.message || e).slice(0, 500), now(), id);
      Object.assign(e, { final: true });
      throw e;
    }
  });

  return { create, get, list, remove, fileFor, entriesCsv: csv, KINDS };
};

Object.assign(module.exports, { entriesCsv, folderFor, csvCell });
