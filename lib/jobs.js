/* ==========================================================================
   Background jobs, kept in SQLite so a restart loses nothing.

   Lanes run side by side, one job at a time each, so a 40-minute video
   transcode never holds up photo previews or voice memos:
     fast     photos, audio, small housekeeping
     video    video transcodes
     offsite  copies to the bucket (network-bound)
     export   archive and ebook builds
   A job that was running when the server stopped goes back in the queue.
   Failures retry with backoff, then stay 'failed' (visible on the health page).
   ========================================================================== */

'use strict';

const LANES = ['fast', 'video', 'offsite', 'export'];
const MAX_ATTEMPTS = { fast: 3, video: 2, offsite: 8, export: 2 };

module.exports = function createJobs({ db, now, log }) {
  now = now || Date.now;
  log = log || console;
  const handlers = new Map();
  const waiters = new Map(LANES.map(l => [l, []]));
  const busy = new Map(LANES.map(l => [l, false]));
  let running = false;

  // Anything 'running' belongs to a server that stopped: put it back.
  db.prepare("UPDATE jobs SET status = 'queued', updated_at = ? WHERE status = 'running'").run(now());

  function register(kind, fn) { handlers.set(kind, fn); }

  // dedupe: don't add a second queued/running job of this kind for the same payload.
  function add(lane, kind, payload, opts) {
    opts = opts || {};
    if (!LANES.includes(lane)) throw new Error('No lane ' + lane);
    const body = JSON.stringify(payload || {});
    if (opts.dedupe) {
      const dup = db.prepare("SELECT id FROM jobs WHERE kind = ? AND payload = ? AND status IN ('queued', 'running')").get(kind, body);
      if (dup) return dup.id;
    }
    const t = now();
    const r = db.prepare('INSERT INTO jobs (lane, kind, payload, run_after, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(lane, kind, body, opts.runAfter || 0, t, t);
    wake(lane);
    return Number(r.lastInsertRowid);
  }

  function wake(lane) {
    const list = waiters.get(lane);
    while (list.length) list.shift()();
  }

  function claim(lane) {
    const t = now();
    const row = db.prepare("SELECT * FROM jobs WHERE lane = ? AND status = 'queued' AND run_after <= ? ORDER BY id LIMIT 1").get(lane, t);
    if (!row) return null;
    const won = db.prepare("UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'queued'").run(t, row.id);
    return won.changes === 1 ? Object.assign(row, { attempts: row.attempts + 1 }) : null;
  }

  async function runOne(lane) {
    const job = claim(lane);
    if (!job) return false;
    const fn = handlers.get(job.kind);
    try {
      if (!fn) throw new Error('No handler for ' + job.kind);
      await fn(JSON.parse(job.payload), job);
      db.prepare("UPDATE jobs SET status = 'done', error = NULL, updated_at = ? WHERE id = ?").run(now(), job.id);
    } catch (e) {
      const max = MAX_ATTEMPTS[lane] || 3;
      const final = job.attempts >= max || e.final;
      const backoff = Math.min(6 * 3600000, 30000 * Math.pow(4, job.attempts - 1));
      db.prepare('UPDATE jobs SET status = ?, error = ?, run_after = ?, updated_at = ? WHERE id = ?')
        .run(final ? 'failed' : 'queued', String(e && e.message || e).slice(0, 1000), now() + backoff, now(), job.id);
      log.error(`[jobs] ${job.kind} #${job.id} ${final ? 'failed' : 'will retry'}: ${e && e.message}`);
      const onFail = handlers.get(job.kind + ':failed');
      if (final && onFail) { try { await onFail(JSON.parse(job.payload), e); } catch (x) {} }
    }
    return true;
  }

  async function loop(lane) {
    while (running) {
      busy.set(lane, true);
      let did = false;
      try { did = await runOne(lane); } catch (e) { log.error('[jobs] lane ' + lane + ': ' + e.message); }
      busy.set(lane, false);
      if (!did && running) {
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 15000);
          waiters.get(lane).push(() => { clearTimeout(timer); resolve(); });
        });
      }
    }
  }

  function start() {
    if (running) return;
    running = true;
    for (const lane of LANES) loop(lane);
  }

  function stop() {
    running = false;
    for (const lane of LANES) wake(lane);
  }

  // For tests and scripts: run queued jobs (that are due) until none are left.
  async function drain(lanes) {
    lanes = lanes || LANES;
    for (let guard = 0; guard < 1000; guard++) {
      let any = false;
      for (const lane of lanes) if (await runOne(lane)) any = true;
      if (!any) return;
    }
  }

  function retry(id) {
    db.prepare("UPDATE jobs SET status = 'queued', run_after = 0, attempts = 0, updated_at = ? WHERE id = ? AND status = 'failed'").run(now(), id);
    const j = db.prepare('SELECT lane FROM jobs WHERE id = ?').get(id);
    if (j) wake(j.lane);
  }

  function stats() {
    const rows = db.prepare('SELECT lane, status, COUNT(*) AS n FROM jobs GROUP BY lane, status').all();
    const out = Object.fromEntries(LANES.map(l => [l, { queued: 0, running: 0, done: 0, failed: 0, busy: busy.get(l) }]));
    for (const r of rows) if (out[r.lane]) out[r.lane][r.status] = r.n;
    return out;
  }

  function failed(limit) {
    return db.prepare("SELECT id, lane, kind, payload, error, attempts, updated_at FROM jobs WHERE status = 'failed' ORDER BY updated_at DESC LIMIT ?").all(limit || 50);
  }

  function prune() { db.prepare("DELETE FROM jobs WHERE status = 'done' AND updated_at < ?").run(now() - 7 * 86400000); }

  return { register, add, start, stop, drain, retry, stats, failed, prune, wake, LANES };
};
