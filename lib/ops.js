/* ==========================================================================
   Keeping the memories safe and the site healthy.

   - nightly: VACUUM INTO data/backups/memorial-YYYY-MM-DD.db, 14 kept, the
     newest gzipped to the bucket
   - every original goes to the bucket once (offsite lane); weekly, every
     object is checked and anything missing goes again
   - weekly: a sample of originals is re-hashed against the stored SHA-256
   - every 15 minutes: sweeps (sign-in links, abandoned uploads and drafts,
     old IP hashes), moderator digests, owner alerts (disk, backups, offsite)
   - withdrawn memories are purged (files, bucket copies, the row) after 7 days

   /healthz answers 200 whenever the database answers: a low disk or a stale
   backup is shown on the admin health page and emailed to the owners, but
   must never make Docker restart the app.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const MB = 1024 * 1024;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const BACKUPS_KEPT = 14;
const BACKUP_RE = /^memorial-\d{4}-\d{2}-\d{2}\.db$/;

function diskFree(dir) {
  try { const st = fs.statfsSync(dir); return st.bavail * st.bsize; } catch (e) { return null; }
}
function diskTotal(dir) {
  try { const st = fs.statfsSync(dir); return st.blocks * st.bsize; } catch (e) { return null; }
}

function backupDir(dataDir) { return path.join(dataDir, 'backups'); }
const dayStamp = ms => new Date(ms).toISOString().slice(0, 10);

function backup(db, dataDir, now) {
  now = now || Date.now();
  const dir = backupDir(dataDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `memorial-${dayStamp(now)}.db`);
  let made = null;
  if (!fs.existsSync(file)) {
    const tmp = file + '.tmp';
    fs.rmSync(tmp, { force: true });
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    try { fs.chmodSync(tmp, 0o600); } catch (e) {}
    fs.renameSync(tmp, file);
    made = file;
  }
  const all = fs.readdirSync(dir).filter(f => BACKUP_RE.test(f)).sort().reverse();
  for (const f of all.slice(BACKUPS_KEPT)) { fs.rmSync(path.join(dir, f), { force: true }); fs.rmSync(path.join(dir, f + '.offsite'), { force: true }); }
  return made;
}

function lastBackup(dataDir) {
  try {
    const dir = backupDir(dataDir);
    const f = fs.readdirSync(dir).filter(x => BACKUP_RE.test(x)).sort().pop();
    if (!f) return null;
    const st = fs.statSync(path.join(dir, f));
    return { file: f, path: path.join(dir, f), at: st.mtimeMs, bytes: st.size, offsite: fs.existsSync(path.join(dir, f + '.offsite')) };
  } catch (e) { return null; }
}

module.exports = function createOps(ctx) {
  const { db, dataDir, jobs, media, offsite, entries, auth, emails, uploads, settings, siteUrl, log } = ctx;
  const now = ctx.now || Date.now;
  const L = log || console;
  const alertsSent = new Map();   // kind -> last time, so an owner hears about a problem once a day, not every 15 minutes

  /* ---------- jobs ---------- */

  jobs.register('media', async ({ id }) => {
    await media.process(id);
  });
  jobs.register('media:failed', async ({ id }, e) => media.markFailed(id, e));

  jobs.register('offsite-media', async ({ id }) => {
    if (!offsite.on) return;
    const m = media.get(id);
    if (!m || m.offsite_at) return;
    const file = media.originalOf(m);
    if (!fs.existsSync(file)) return;
    await offsite.putFile(offsite.keys.media(m), file, { size: m.size, sha: m.sha256, contentType: m.mime || 'application/octet-stream' });
    db.prepare('UPDATE media SET offsite_at = ?, offsite_verified_at = ? WHERE id = ?').run(now(), now(), id);
  });

  jobs.register('offsite-db', async () => {
    if (!offsite.on) return;
    const last = lastBackup(dataDir);
    if (!last || last.offsite) return;
    await offsite.putBuffer(offsite.keys.db(last.file), zlib.gzipSync(fs.readFileSync(last.path)), 'application/gzip');
    fs.writeFileSync(last.path + '.offsite', new Date(now()).toISOString() + '\n');
  });

  jobs.register('offsite-delete', async ({ key }) => { if (offsite.on) await offsite.remove(key); });

  // Weekly: is every original still in the bucket? Anything missing goes again.
  jobs.register('offsite-verify', async () => {
    if (!offsite.on) return;
    const rows = db.prepare('SELECT * FROM media WHERE offsite_at IS NOT NULL').all();
    let missing = 0;
    for (const m of rows) {
      const h = await offsite.head(offsite.keys.media(m));
      if (h && h.size === m.size) db.prepare('UPDATE media SET offsite_verified_at = ? WHERE id = ?').run(now(), m.id);
      else { missing++; db.prepare('UPDATE media SET offsite_at = NULL WHERE id = ?').run(m.id); jobs.add('offsite', 'offsite-media', { id: m.id }, { dedupe: true }); }
    }
    lastVerify = { at: now(), checked: rows.length, missing };
  });

  // Weekly: re-read a sample of originals and compare with the hash taken when they arrived.
  jobs.register('integrity', async () => {
    const rows = db.prepare('SELECT * FROM media WHERE sha256 IS NOT NULL ORDER BY random() LIMIT 40').all();
    const bad = [];
    for (const m of rows) {
      const file = media.originalOf(m);
      if (!fs.existsSync(file)) { bad.push(m.id + ' (missing)'); continue; }
      const h = await offsite.hashFile(file);
      if (h !== m.sha256) bad.push(m.id + ' (changed)');
    }
    lastIntegrity = { at: now(), checked: rows.length, bad };
    if (bad.length) alert('integrity', 'Some original files failed their check', `These originals no longer match what was uploaded:\n${bad.join('\n')}\n\nRestore them from the bucket (see README, Restoring).`);
  });

  // A withdrawn memory, a week on: its files, its bucket copies and the row go.
  jobs.register('purge-entry', async ({ id }) => {
    const e = db.prepare('SELECT id, status FROM entries WHERE id = ?').get(id);
    if (!e || e.status !== 'withdrawn') return;
    for (const m of db.prepare('SELECT * FROM media WHERE entry_id = ?').all(id)) {
      if (m.offsite_at && offsite.on) jobs.add('offsite', 'offsite-delete', { key: offsite.keys.media(m) });
      media.removeFiles(m);
    }
    db.prepare('DELETE FROM media WHERE entry_id = ?').run(id);
    db.prepare('DELETE FROM revisions WHERE entry_id = ?').run(id);
    db.prepare('DELETE FROM entries WHERE id = ?').run(id);
    entries.audit('system', 'purged', id);
  });

  // A moderator deleted one file from a memory.
  jobs.register('delete-media', async ({ id }) => {
    const m = media.get(id);
    if (!m) return;
    if (m.offsite_at && offsite.on) jobs.add('offsite', 'offsite-delete', { key: offsite.keys.media(m) });
    media.removeFiles(m);
    db.prepare('DELETE FROM media WHERE id = ?').run(id);
  });

  let lastVerify = null, lastIntegrity = null;

  /* ---------- alerts to the owners ---------- */

  function alert(kind, subject, text) {
    L.error(`[ops] ${subject}: ${text}`);
    const last = alertsSent.get(kind) || 0;
    if (now() - last < DAY) return;
    alertsSent.set(kind, now());
    for (const email of auth.owners) emails.ownerAlert(email, subject, text).catch(() => {});
  }

  /* ---------- moderator digests ---------- */

  async function digests() {
    const mods = auth.members().filter(m => m.alerts === 'digest' || m.alerts === 'daily');
    for (const m of mods) {
      const since = m.last_digest_at || 0;
      if (now() - since < (m.alerts === 'daily' ? DAY : HOUR)) continue;
      const fresh = db.prepare("SELECT id, name, body FROM entries WHERE status = 'pending' AND created_at > ? ORDER BY created_at").all(since);
      db.prepare(`INSERT INTO moderators (email, name, role, created_at, last_digest_at) VALUES (?, '', ?, ?, ?)
        ON CONFLICT(email) DO UPDATE SET last_digest_at = excluded.last_digest_at`).run(m.email, m.role, now(), now());
      if (fresh.length && since) await emails.newMemories(m.email, fresh);
    }
  }

  // A new memory, for moderators who want each one as it comes.
  function notifyNew(entry) {
    for (const m of auth.members()) if (m.alerts === 'immediate') emails.newMemories(m.email, [entry]).catch(() => {});
  }

  /* ---------- the schedule ---------- */

  function backups() {
    try {
      const f = backup(db, dataDir, now());
      if (f) L.log('[ops] backed up to ' + f);
      if (offsite.on) jobs.add('offsite', 'offsite-db', {}, { dedupe: true });
    } catch (e) { alert('backup', 'The nightly backup failed', String(e && e.stack || e)); }
  }

  function mirrorBacklog() {
    if (!offsite.on) return 0;
    const rows = db.prepare("SELECT id FROM media WHERE offsite_at IS NULL AND status != 'failed'").all();
    for (const r of rows) jobs.add('offsite', 'offsite-media', { id: r.id }, { dedupe: true });
    return rows.length;
  }

  function sweeps() {
    try {
      auth.sweep();
      uploads.sweep();
      jobs.prune();
      db.prepare('UPDATE entries SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND created_at < ?').run(now() - 30 * DAY);
      db.prepare('DELETE FROM drafts WHERE ip_hash IS NOT NULL AND entry_id IS NULL AND created_at < ?').run(now() - 30 * DAY);
      const h = health();
      if (h.disk.low) alert('disk', 'The memorial is running low on disk', `${h.disk.freeGB} GB free (keeping ${h.disk.reserveGB} GB in reserve). Big uploads are paused until there's room: give the server a bigger disk, or delete old exports.`);
      if (h.backup.stale) alert('backup-stale', 'Backups have stopped', `The newest local backup is ${h.backup.localAgeHours == null ? 'missing' : h.backup.localAgeHours + ' hours old'}${offsite.on ? `; the newest off-box copy is ${h.backup.offsiteAgeHours == null ? 'missing' : h.backup.offsiteAgeHours + ' hours old'}` : ''}.`);
      if (offsite.on && offsite.status.lastError) alert('offsite', 'Copies to the bucket are failing', `The bucket ${offsite.status.lastError} (since ${offsite.status.lastErrorAt}).`);
      digests().catch(e => L.error('[ops] digests: ' + e.message));
    } catch (e) { L.error('[ops] sweep failed: ' + (e && e.stack || e)); }
  }

  function weekly() {
    jobs.add('offsite', 'offsite-verify', {}, { dedupe: true });
    jobs.add('fast', 'integrity', {}, { dedupe: true });
  }

  // Backups before the checks: otherwise a brand-new site, with no backup yet, emails its owner that backups have stopped.
  function firstRound() { backups(); mirrorBacklog(); sweeps(); }

  let timers = [];
  function start() {
    const t0 = setTimeout(firstRound, 5000); t0.unref();
    const a = setInterval(sweeps, 15 * 60000); a.unref();
    const b = setInterval(() => { backups(); mirrorBacklog(); }, HOUR); b.unref();
    const c = setInterval(weekly, 7 * DAY); c.unref();
    // The first weekly check a day after boot, so a fresh deploy doesn't HEAD every object at once.
    const d = setTimeout(weekly, DAY); d.unref();
    timers = [t0, a, b, c, d];
  }
  function stop() { for (const t of timers) { clearTimeout(t); clearInterval(t); } }

  /* ---------- health ---------- */

  function health() {
    let dbOk = false;
    try { dbOk = db.prepare('SELECT 1 AS ok').get().ok === 1; } catch (e) {}
    const free = diskFree(dataDir), total = diskTotal(dataDir);
    const reserveGB = settings.get('limits').reserveGB;
    const last = lastBackup(dataDir);
    const localAgeHours = last ? Math.round((now() - last.at) / HOUR * 10) / 10 : null;
    const offsiteAgeHours = offsite.on && offsite.status.lastOk ? Math.round((now() - Date.parse(offsite.status.lastOk)) / HOUR * 10) / 10 : null;
    const backlog = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM media WHERE offsite_at IS NULL").get();
    return {
      db: dbOk,
      disk: {
        freeGB: free == null ? null : Math.round(free / 1024 / MB * 10) / 10,
        totalGB: total == null ? null : Math.round(total / 1024 / MB * 10) / 10,
        reserveGB, low: free != null && free - uploads.reservedBytes() < reserveGB * 1024 * MB,
        uploadingMB: Math.round(uploads.reservedBytes() / MB)
      },
      backup: {
        last: last ? { file: last.file, at: last.at, bytes: last.bytes, offsite: last.offsite } : null,
        localAgeHours, offsiteAgeHours: offsite.on ? offsiteAgeHours : 'off',
        stale: localAgeHours == null || localAgeHours > 30 || (offsite.on && last && !last.offsite && localAgeHours > 6)
      },
      offsite: { on: offsite.on, lastOk: offsite.status.lastOk, lastError: offsite.status.lastError, lastErrorAt: offsite.status.lastErrorAt,
        backlog: backlog.n, backlogMB: Math.round(backlog.b / MB), bucket: offsite.on ? offsite.settings.bucket : null, prefix: offsite.on ? offsite.settings.prefix : null,
        lastVerify },
      integrity: lastIntegrity,
      tools: media.tools,
      jobs: jobs.stats(),
      media: media.usage()
    };
  }

  return { start, stop, firstRound, health, backup: () => backup(db, dataDir, now()), lastBackup: () => lastBackup(dataDir), notifyNew, alert, mirrorBacklog, digests, sweeps };
};

Object.assign(module.exports, { diskFree, backup, lastBackup, backupDir, BACKUP_RE });
