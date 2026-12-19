/* ==========================================================================
   Moderator sign-in: an emailed link and a 6-digit code, then a session.
   Nobody gets an account by signing in. Only ADMIN_EMAILS (owners, always) and
   moderators an owner invited (and hasn't removed) may sign in. Everyone
   else's request is answered the same way and no email goes out.

   - The link carries a 192-bit token; only its SHA-256 is stored.
   - The code is stored as an HMAC with the server secret and dies after five
     wrong tries.
   - A link or code is consumed in one conditional UPDATE, so two requests
     racing for it can't both win.
   ========================================================================== */

'use strict';

const crypto = require('crypto');

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
const LINK_TTL = 20 * MINUTE;
const CODE_TRIES = 5;
const SESSION_TTL = 60 * DAY;

const AUTH_LIMITS = {
  'magic:account': { max: 4, windowSeconds: 15 * 60 },
  'magic:address': { max: 20, windowSeconds: 15 * 60 },
  'code:address': { max: 30, windowSeconds: 15 * 60 },
  'lost:address': { max: 5, windowSeconds: 60 * 60 },
  'lost:mailbox': { max: 3, windowSeconds: 24 * 60 * 60 }
};

const stored = raw => crypto.createHash('sha256').update(String(raw), 'utf8').digest('hex');
const newId = () => crypto.randomBytes(9).toString('base64url');

function cleanEmail(v) {
  const e = String(v == null ? '' : v).trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}

function safeNext(v) {
  const s = String(v || '');
  return /^\/(?![/\\])[\x21-\x7e]*$/.test(s) && s.length <= 300 ? s : '';
}

module.exports = function createAuth(opts) {
  const db = opts.db;
  const secret = opts.secret;
  const now = opts.now || Date.now;
  const ALERTS = ['immediate', 'digest', 'daily', 'off'];
  const owners = new Set(String(opts.ownerEmails || '').split(',').map(cleanEmail).filter(Boolean));

  const hmac = (...parts) => crypto.createHmac('sha256', secret).update(parts.join('\n')).digest('hex');

  /* ---------- who may sign in ---------- */

  // { email, name, role, alerts } for an owner or a current moderator, else null.
  function member(email) {
    email = cleanEmail(email);
    if (!email) return null;
    const row = db.prepare('SELECT * FROM moderators WHERE email = ?').get(email);
    if (owners.has(email)) return Object.assign({ email, name: '', alerts: 'digest' }, row || {}, { role: 'owner', removed_at: null, envOwner: true });
    if (!row || row.removed_at) return null;
    return row;
  }

  function members() {
    const rows = db.prepare('SELECT * FROM moderators WHERE removed_at IS NULL ORDER BY created_at').all();
    const out = new Map(rows.map(r => [r.email, r]));
    for (const e of owners) out.set(e, Object.assign({ email: e, name: '', alerts: 'digest', created_at: 0 }, out.get(e) || {}, { role: 'owner', envOwner: true }));
    return [...out.values()];
  }

  function invite(email, name, role, by) {
    email = cleanEmail(email);
    if (!email) throw Object.assign(new Error("That doesn't look like an email address."), { status: 400 });
    role = role === 'owner' ? 'owner' : 'moderator';
    db.prepare(`INSERT INTO moderators (email, name, role, invited_by, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET name = COALESCE(NULLIF(excluded.name, ''), moderators.name), role = excluded.role,
        removed_at = NULL, invited_by = excluded.invited_by`).run(email, String(name || '').trim().slice(0, 80), role, by, now());
    return member(email);
  }

  function remove(email) {
    email = cleanEmail(email);
    if (owners.has(email)) throw Object.assign(new Error("Owners named in ADMIN_EMAILS are changed in the server's environment, not here."), { status: 400 });
    db.prepare('UPDATE moderators SET removed_at = ? WHERE email = ?').run(now(), email);
    endAllSessions(email);
    db.prepare('UPDATE magic_links SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL').run(now(), email);
  }

  function setPrefs(email, prefs) {
    email = cleanEmail(email);
    const m = member(email);
    if (!m) return null;
    const alerts = ALERTS.includes(prefs.alerts) ? prefs.alerts : m.alerts;
    const name = prefs.name != null ? String(prefs.name).trim().slice(0, 80) : m.name;
    db.prepare(`INSERT INTO moderators (email, name, role, alerts, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET name = excluded.name, alerts = excluded.alerts`).run(email, name, m.role, alerts, now());
    return member(email);
  }

  /* ---------- attempt limits ---------- */

  function decide(kind, key, record) {
    const limit = AUTH_LIMITS[kind];
    const bucket = hmac('limit', kind, String(key).trim().toLowerCase());
    const t = now(), windowMs = limit.windowSeconds * 1000;
    const row = db.prepare('SELECT started_at, count FROM auth_limits WHERE bucket = ?').get(bucket);
    const live = row && t < row.started_at + windowMs ? row : null;
    if (!record) return { allowed: !live || live.count < limit.max };
    const next = live ? { started_at: live.started_at, count: live.count + 1 } : { started_at: t, count: 1 };
    db.prepare('INSERT INTO auth_limits (bucket, started_at, count) VALUES (?, ?, ?) ON CONFLICT(bucket) DO UPDATE SET started_at = excluded.started_at, count = excluded.count')
      .run(bucket, next.started_at, next.count);
    return { allowed: next.count <= limit.max, retryAfterSeconds: Math.max(1, Math.ceil((next.started_at + windowMs - t) / 1000)) };
  }
  const attempt = (kind, key) => decide(kind, key, true);

  /* ---------- links and codes ---------- */

  function startSignIn(email, nextPath) {
    email = cleanEmail(email);
    if (!email) throw Object.assign(new Error("That doesn't look like an email address."), { status: 400 });
    const t = now();
    const raw = crypto.randomBytes(24).toString('base64url');
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    db.prepare('UPDATE magic_links SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL').run(t, email);
    db.prepare('INSERT INTO magic_links (id, email, token_hash, code_hmac, next_path, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(newId(), email, stored(raw), hmac('code', email, code), safeNext(nextPath) || null, t, t + LINK_TTL);
    return { email, token: raw, code, expiresAt: t + LINK_TTL };
  }

  function peekLink(raw) {
    const row = db.prepare('SELECT email, next_path, expires_at, consumed_at FROM magic_links WHERE token_hash = ?').get(stored(raw || ''));
    if (!row) return { ok: false, error: 'not_found' };
    if (row.consumed_at) return { ok: false, error: 'consumed' };
    if (row.expires_at <= now()) return { ok: false, error: 'expired' };
    return { ok: true, email: row.email };
  }

  function consumeLink(raw) {
    const t = now();
    const row = db.prepare('SELECT id, email, next_path, expires_at, consumed_at FROM magic_links WHERE token_hash = ?').get(stored(raw || ''));
    if (!row || row.consumed_at || row.expires_at <= t) return { ok: false };
    const won = db.prepare('UPDATE magic_links SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?').run(t, row.id, t);
    if (won.changes !== 1) return { ok: false };
    return { ok: true, email: row.email, next: row.next_path || '' };
  }

  function consumeCode(email, code) {
    email = cleanEmail(email);
    code = String(code == null ? '' : code).replace(/\D/g, '');
    if (!email || code.length !== 6) return { ok: false, error: 'bad_code' };
    const t = now();
    const row = db.prepare('SELECT id, code_hmac, code_tries, next_path FROM magic_links WHERE email = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1').get(email, t);
    if (!row) return { ok: false, error: 'expired' };
    const good = Buffer.from(row.code_hmac, 'hex'), got = Buffer.from(hmac('code', email, code), 'hex');
    if (!crypto.timingSafeEqual(good, got)) {
      db.prepare('UPDATE magic_links SET code_tries = code_tries + 1, consumed_at = CASE WHEN code_tries + 1 >= ? THEN ? ELSE consumed_at END WHERE id = ?').run(CODE_TRIES, t, row.id);
      return { ok: false, error: row.code_tries + 1 >= CODE_TRIES ? 'too_many' : 'bad_code' };
    }
    const won = db.prepare('UPDATE magic_links SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?').run(t, row.id, t);
    if (won.changes !== 1) return { ok: false, error: 'expired' };
    return { ok: true, email, next: row.next_path || '' };
  }

  /* ---------- sessions ---------- */

  function startSession(email) {
    const m = member(email);
    if (!m) return null;
    const t = now();
    const raw = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (id, email, token_hash, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId(), m.email, stored(raw), t, t + SESSION_TTL, t);
    db.prepare(`INSERT INTO moderators (email, name, role, created_at, last_login_at) VALUES (?, '', ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET last_login_at = excluded.last_login_at`).run(m.email, m.role, t, t);
    return { member: member(m.email), token: raw, maxAgeSec: SESSION_TTL / 1000 };
  }

  // The moderator behind a session cookie, or null. Removed moderators lose their sessions at once.
  function sessionMember(raw) {
    if (!raw || raw.length > 100) return null;
    const t = now();
    const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(stored(raw));
    if (!s) return null;
    if (s.expires_at <= t) { db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id); return null; }
    const m = member(s.email);
    if (!m) { db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id); return null; }
    if (s.expires_at - t < SESSION_TTL / 2) db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE id = ?').run(t + SESSION_TTL, t, s.id);
    else if (t - s.last_seen_at > 10 * MINUTE) db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(t, s.id);
    return m;
  }

  function endSession(raw) { if (raw) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(stored(raw)); }
  function endAllSessions(email) { return db.prepare('DELETE FROM sessions WHERE email = ?').run(cleanEmail(email)).changes; }

  function sweep() {
    const t = now();
    db.prepare('DELETE FROM magic_links WHERE expires_at < ?').run(t - DAY);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
    db.prepare('DELETE FROM auth_limits WHERE started_at < ?').run(t - DAY);
  }

  /* ---------- backup tokens (scripts/backup-pull.ps1, scripts/make-book.js) ---------- */

  function newBackupToken(label, by) {
    const raw = 'rmb_' + crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO tokens (id, kind, token_hash, label, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(newId(), 'backup', stored(raw), String(label || 'Backup').slice(0, 80), by, now());
    return raw;
  }
  function backupToken(raw) {
    if (!raw || raw.length > 120) return null;
    const row = db.prepare("SELECT * FROM tokens WHERE token_hash = ? AND kind = 'backup' AND revoked_at IS NULL").get(stored(raw));
    if (!row) return null;
    if (!row.last_used_at || now() - row.last_used_at > MINUTE) db.prepare('UPDATE tokens SET last_used_at = ? WHERE id = ?').run(now(), row.id);
    return row;
  }
  function listTokens() { return db.prepare("SELECT id, label, created_by, created_at, last_used_at FROM tokens WHERE kind = 'backup' AND revoked_at IS NULL ORDER BY created_at DESC").all(); }
  function revokeToken(id) { db.prepare('UPDATE tokens SET revoked_at = ? WHERE id = ?').run(now(), id); }

  return {
    member, members, invite, remove, setPrefs, isOwnerEmail: e => owners.has(cleanEmail(e)), owners: [...owners],
    attempt, startSignIn, peekLink, consumeLink, consumeCode, startSession, sessionMember, endSession, endAllSessions, sweep,
    newBackupToken, backupToken, listTokens, revokeToken
  };
};

Object.assign(module.exports, { cleanEmail, safeNext, LINK_TTL, SESSION_TTL, CODE_TRIES });
