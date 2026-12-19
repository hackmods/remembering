/* ==========================================================================
   The server: routes, security headers, and the glue between the pieces.
   createApp({ dataDir, env }) -> { handler, start, close, ... }
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const H = require('./http');
const { open } = require('./db');
const readSecret = require('./secret');
const createSettings = require('./settings');
const createEntries = require('./entries');
const createAuth = require('./auth');
const createMail = require('./mail');
const createEmails = require('./emails');
const createMedia = require('./media');
const createJobs = require('./jobs');
const createUploads = require('./uploads');
const createOffsite = require('./offsite');
const createOps = require('./ops');
const createExports = require('./exports');
const createSeal = require('./seal');
const G = require('./glasses');
const { PROMPT_KEYS, hashToken, longId, token, ID_RE, normalizeId } = require('./content');
const { truthy, cleanEmail } = require('./entries');
const views = require('../views');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');


module.exports = function createApp(opts) {
  opts = opts || {};
  const env = opts.env || process.env;
  const now = opts.now || Date.now;
  const log = opts.log || console;
  const dataDir = path.resolve(opts.dataDir || env.DATA_DIR || path.join(__dirname, '..', 'data'));
  fs.mkdirSync(dataDir, { recursive: true });
  const prod = env.NODE_ENV === 'production';
  const PUBLIC_URL = String(env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const startedAt = now();

  const db = open(path.join(dataDir, 'memorial.db'));
  const settings = createSettings(db);
  const secret = readSecret(env, dataDir);
  const seal = createSeal(secret, 'memorial');
  const ipHash = ip => crypto.createHmac('sha256', secret).update('ip\n' + ip).digest('hex').slice(0, 32);

  let lastOrigin = '';
  const siteUrl = () => PUBLIC_URL || lastOrigin || `http://localhost:${env.PORT || 3000}`;

  const mail = createMail({ env, dataDir, prod, outbox: opts.outbox, siteName: () => settings.get('site_name') });
  const emails = createEmails({ mail, siteUrl, settings });
  const auth = createAuth({ db, secret, now, ownerEmails: env.ADMIN_EMAILS || '' });
  const entries = createEntries({ db, settings, now });
  const jobs = createJobs({ db, now, log });
  const media = createMedia({ db, dataDir, tools: opts.tools, now, log });
  const diskFree = opts.diskFree || (() => createOps.diskFree(dataDir));
  const uploads = createUploads({ db, dataDir, settings, media, jobs, now, diskFree });
  const offsite = createOffsite({ env, fetch: opts.fetch, now, log });
  const ops = createOps({ db, dataDir, jobs, media, offsite, entries, auth, emails, uploads, settings, siteUrl, now, log });
  const exportsApi = createExports({ db, dataDir, entries, media, settings, jobs, siteUrl, now, log });

  /* ---------- static assets, versioned by content ---------- */

  const assetVersions = new Map();
  function asset(p) {
    if (!assetVersions.has(p) || !prod) {
      let v = 'dev';
      try { v = crypto.createHash('sha1').update(fs.readFileSync(path.join(PUBLIC_DIR, p))).digest('hex').slice(0, 10); } catch (e) {}
      assetVersions.set(p, v);
    }
    return p + '?v=' + assetVersions.get(p);
  }

  /* ---------- security headers ---------- */

  const CSP = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
    "media-src 'self' blob:", "font-src 'self'", "connect-src 'self'", "manifest-src 'self'", "object-src 'none'",
    "frame-src https://www.youtube-nocookie.com https://player.vimeo.com", "worker-src 'self' blob:",
    "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"
  ].join('; ');
  const noindex = () => env.NOINDEX === '1' || !!settings.get('noindex');
  function securityHeaders(res) {
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self), screen-wake-lock=(self)');
    if (PUBLIC_URL.startsWith('https:')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    if (noindex()) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }

  /* ---------- who is asking ---------- */

  const MOD_COOKIE = 'mod', FAM_COOKIE = 'fam', MY_COOKIE = 'my';
  function moderator(req) {
    if (req._mod !== undefined) return req._mod;
    req._mod = auth.sessionMember(H.readCookie(req, MOD_COOKIE)) || null;
    return req._mod;
  }
  function familyKey() { return String(settings.get('family_passcode_hash') || '').slice(0, 12); }
  function family(req) {
    if (moderator(req)) return true;
    const key = familyKey();
    if (!key) return false;
    const v = seal.verify(H.readCookie(req, FAM_COOKIE));
    if (!v) return false;
    const [k, exp] = v.split(':');
    return k === key && Number(exp) > now();
  }
  function myEntryId(req) {
    const v = seal.verify(H.readCookie(req, MY_COOKIE));
    if (!v) return null;
    const [id, exp] = v.split(':');
    return Number(exp) > now() ? id : null;
  }
  function bearer(req) {
    const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
    return m ? auth.backupToken(m[1]) : null;
  }

  const ctxFor = req => ({ asset, settings, entries, siteUrl, mod: moderator(req), family: family(req), noindex: noindex(), sandbox: examplesWanted(), req, years: settings.years(), path: req.url.split('?')[0] });

  /* ---------- helpers ---------- */

  const page = (req, res, status, body, headers) => H.htmlPage(res, status, body, headers);
  const notFound = (req, res) => page(req, res, 404, views.public.notFound(ctxFor(req)));
  const message = (req, res, status, title, text) => page(req, res, status, views.public.message(ctxFor(req), { title, text }));

  function err(res, e) {
    const status = e.status || 500;
    if (status >= 500) log.error('[app]', e && e.stack || e);
    const body = { error: status >= 500 ? 'Something went wrong on our side. Please try again.' : e.message };
    if (e.offset != null) body.offset = e.offset;
    if (e.diskFull) body.diskFull = true;
    return H.json(res, status, body);
  }

  function apiGuard(req, res) {
    // JSON APIs need our header: a form on another site can't send it.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-memorial'] !== '1') { H.fail(res, 403, 'Missing header.'); return false; }
    return true;
  }

  function limit(req, res, bucket, max, windowMs, msg) {
    if (H.limited(bucket, ipHash(H.clientIp(req)), max, windowMs)) {
      H.fail(res, 429, msg || "That's a lot in a short time. Please wait a little and try again.");
      return true;
    }
    return false;
  }

  /* ---------- drafts (the share form's id before the memory is saved) ---------- */

  function newDraft(req, purpose, by) {
    const id = longId(), tok = token();
    db.prepare('INSERT INTO drafts (id, token_hash, ip_hash, by_moderator, purpose, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, hashToken(tok), ipHash(H.clientIp(req)), by || null, purpose || 'entry', now());
    return { id, token: tok, ts: seal.sign('ts:' + now()) };
  }
  function draftFrom(req, body) {
    const id = String((body && body.draft) || req.headers['x-draft'] || '');
    const tok = String((body && body.draftToken) || req.headers['x-draft-token'] || '');
    if (!id || !tok) return null;
    const d = db.prepare('SELECT * FROM drafts WHERE id = ?').get(id);
    if (!d) return null;
    const a = Buffer.from(d.token_hash), b = Buffer.from(hashToken(tok));
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? d : null;
  }

  // Who an upload belongs to: a draft, a memory (its private link), or a moderator's draft.
  function uploadOwner(req, body) {
    const manage = String(req.headers['x-manage'] || (body && body.manage) || '');
    if (manage) {
      const e = entries.byManageToken(manage);
      return e ? { entry_id: e.id, purpose: 'entry' } : null;
    }
    const d = draftFrom(req, body);
    if (!d) return null;
    if (d.by_moderator && !moderator(req)) return null;
    if (d.entry_id) return { entry_id: d.entry_id, draft_id: d.id, purpose: d.purpose };
    return { draft_id: d.id, purpose: d.purpose };
  }

  /* ---------- the routes ---------- */

  const routes = [];
  const route = (method, pattern, fn) => routes.push({ method, pattern, fn });

  // Public pages
  route('GET', /^\/$/, (req, res, m, url) => {
    const q = wallQuery(url);
    const list = entries.list(Object.assign({ scope: 'public', limit: 24 }, q));
    const featured = entries.list({ scope: 'public', featured: true, limit: 8 }).entries;
    page(req, res, 200, views.public.home(ctxFor(req), { list, featured, q, totals: entries.totals('public'), glasses: glasses(), sharing: settings.sharing(now()), portrait: portrait() }));
  });

  function wallQuery(url) {
    const p = url.searchParams;
    const q = {};
    if (PROMPT_KEYS.includes(p.get('chapter'))) q.chapter = p.get('chapter');
    if (settings.knownRelationships().some(r => r.key === p.get('rel'))) q.rel = p.get('rel');
    if (['photo', 'voice', 'video'].includes(p.get('has'))) q.has = p.get('has');
    if (p.get('sort') === 'shuffle') { q.sort = 'shuffle'; q.seed = Number(p.get('seed')) || (Math.floor(Math.random() * 99999) + 1); }
    q.offset = Math.max(0, Number(p.get('offset')) || 0);
    return q;
  }

  route('GET', /^\/api\/wall$/, (req, res, m, url) => {
    const scope = url.searchParams.get('scope') === 'family' && family(req) ? 'family' : 'public';
    const q = wallQuery(url);
    const list = entries.list(Object.assign({ scope, limit: 24 }, q));
    H.json(res, 200, { html: String(views.public.cards(ctxFor(req), list.entries, scope)), more: list.more, next: q.offset + list.entries.length, seed: q.seed || null });
  });

  route('GET', /^\/m\/([^/]+)\/?$/, (req, res, m) => {
    const id = normalizeId(decodeURIComponent(m[1]));
    if (!ID_RE.test(id)) return notFound(req, res);
    if (id !== m[1]) return H.redirect(res, '/m/' + id, 301);
    const kind = entries.lookup(id);
    if (kind === 'missing' && !moderator(req)) return notFound(req, res);
    if (kind === 'family' && !family(req)) return page(req, res, 200, views.public.familyGate(ctxFor(req), { next: '/m/' + id, forEntry: true }));
    const scope = moderator(req) ? 'admin' : kind === 'family' ? 'family' : 'public';
    const e = entries.get(id, scope);
    if (!e) return notFound(req, res);
    page(req, res, 200, views.public.entryPage(ctxFor(req), e, { scope }), kind === 'family' ? { 'Cache-Control': 'private, no-cache' } : null);
  });

  route('GET', /^\/notes\/?$/, (req, res) => {
    const list = entries.list({ scope: 'public', chapter: 'advice', limit: 100 });
    page(req, res, 200, views.public.notes(ctxFor(req), { entries: list.entries }));
  });

  route('GET', /^\/voices\/?$/, (req, res) => H.redirect(res, '/?has=voice#wall', 302));

  route('GET', /^\/about\/?$/, (req, res) => page(req, res, 200, views.public.about(ctxFor(req), { portrait: portrait(), totals: entries.totals('public') })));

  route('GET', /^\/share\/?$/, (req, res) => {
    const sharing = settings.sharing(now());
    page(req, res, 200, views.public.share(ctxFor(req), { sharing, limits: settings.get('limits') }));
  });

  // The family room
  route('GET', /^\/family\/?$/, (req, res, m, url) => {
    if (!family(req)) return page(req, res, 200, views.public.familyGate(ctxFor(req), { next: '/family', notSet: !familyKey() }));
    const q = wallQuery(url);
    const list = entries.list(Object.assign({ scope: 'family', limit: 24 }, q));
    page(req, res, 200, views.public.familyHome(ctxFor(req), { list, q, totals: entries.totals('family') }), { 'Cache-Control': 'private, no-cache' });
  });
  route('POST', /^\/family\/?$/, async (req, res) => {
    if (!H.sameSite(req)) return H.send(res, 403, 'Forbidden');
    const b = await H.readBody(req);
    const next = /^\/(family|m\/[2-9A-HJKMNP-TV-Z]{7})$/.test(b.next || '') ? b.next : '/family';
    if (limit(req, res, 'family', 10, 15 * 60000)) return;
    const stored = settings.get('family_passcode_hash');
    const ok = stored && checkPasscode(String(b.passcode || ''), stored);
    if (!ok) return page(req, res, 401, views.public.familyGate(ctxFor(req), { next, error: true, notSet: !stored }));
    const exp = now() + 180 * 86400000;
    H.send(res, 303, '', { Location: next, 'Set-Cookie': H.cookie(req, FAM_COOKIE, seal.sign(`${familyKey()}:${exp}`), 180 * 86400) });
  });

  // A contributor's own memory, through its private link
  route('GET', /^\/my\/([\w-]{20,60})\/?$/, (req, res, m, url) => {
    const e = entries.byManageToken(m[1]);
    if (!e) return page(req, res, 404, views.public.message(ctxFor(req), { title: 'That link has expired', text: 'It may have been replaced by a newer one. If you left your email address, you can get fresh links on the "Lost your link?" page.', link: { href: '/my', label: 'Lost your link?' } }));
    const exp = now() + 7 * 86400000;
    page(req, res, 200, views.public.myPage(ctxFor(req), e, { token: m[1], limits: settings.get('limits') }), {
      'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
      'Set-Cookie': H.cookie(req, MY_COOKIE, seal.sign(`${e.id}:${exp}`), 7 * 86400, { sameSite: 'Strict' })
    });
  });
  route('GET', /^\/my\/?$/, (req, res) => page(req, res, 200, views.public.lost(ctxFor(req), {})));

  // Admin pages (each checks the session)
  route('GET', /^\/admin\/login\/?$/, (req, res, m, url) => {
    if (moderator(req)) return H.redirect(res, '/admin', 302);
    page(req, res, 200, views.admin.login(ctxFor(req), { email: url.searchParams.get('email') || '', next: url.searchParams.get('next') || '' }));
  });

  /* ---------- the public API ---------- */

  route('POST', /^\/api\/drafts$/, (req, res) => {
    const mod = moderator(req);
    if (!mod && limit(req, res, 'draft', 40, 3600000)) return;
    H.json(res, 200, newDraft(req, 'entry', mod ? mod.email : null));
  });

  route('POST', /^\/api\/entries$/, async (req, res) => {
    const b = await H.readBody(req);
    const mod = moderator(req);
    if (!mod && limit(req, res, 'submit', 12, 3600000, "You've shared a lot in the last hour. Thank you! Please wait a little before sharing more.")) return;
    // The honeypot: people never see this field; bots fill it in. Answer as if it worked.
    if (b.website) return H.json(res, 200, { id: 'THANKS', manage: '', bot: true });
    const draft = draftFrom(req, b);
    if (!draft) return H.fail(res, 400, 'This page has been open a long time. Please copy your words, reload the page, and paste them back.');
    if (draft.entry_id) return H.fail(res, 409, 'This memory was already saved. Use your private link to change it.');
    const sharing = settings.sharing(now());
    if (sharing === 'closed' && !mod) return H.fail(res, 403, 'Sharing has closed. Thank you to everyone who took part.');
    const flags = [];
    if (!mod) {
      const ts = seal.verify(b.ts);
      const at = ts && ts.startsWith('ts:') ? Number(ts.slice(3)) : 0;
      if (!at || now() - at < 2500) flags.push('filled in very fast');
      const links = (String(b.body || '').match(/https?:\/\//g) || []).length;
      if (links > 3) flags.push(`${links} links`);
    }
    const out = entries.create(b, { ipHash: ipHash(H.clientIp(req)), draft, flag: flags.join(', ') || null, moderator: mod ? mod.email : null });
    const manageUrl = `${siteUrl()}/my/${out.manageToken}`;
    if (!mod) {
      emails.receipt(out.entry, manageUrl).catch(() => {});
      ops.notifyNew(out.entry);
    }
    H.json(res, 200, { id: out.entry.id, manage: '/my/' + out.manageToken, manageUrl });
  });

  route('POST', /^\/api\/my\/([\w-]{20,60})$/, async (req, res, m) => {
    const e = entries.byManageToken(m[1]);
    if (!e) return H.fail(res, 404, 'That link has expired.');
    const b = await H.readBody(req);
    const fields = {};
    for (const k of ['body', 'name', 'visibility', 'book', 'notify', 'rights']) if (k in b) fields[k] = b[k];
    const updated = entries.contributorUpdate(e, fields);
    H.json(res, 200, { ok: true, status: updated.status, pending: updated.pending_body != null });
  });
  route('POST', /^\/api\/my\/([\w-]{20,60})\/withdraw$/, async (req, res, m) => {
    const e = entries.byManageToken(m[1]);
    if (!e) return H.fail(res, 404, 'That link has expired.');
    entries.withdraw(e);
    jobs.add('fast', 'purge-entry', { id: e.id }, { runAfter: now() + 7 * 86400000 });
    H.json(res, 200, { ok: true });
  });
  route('POST', /^\/api\/my\/([\w-]{20,60})\/media\/([\w-]+)\/delete$/, async (req, res, m) => {
    const e = entries.byManageToken(m[1]);
    if (!e) return H.fail(res, 404, 'That link has expired.');
    const md = media.get(m[2]);
    if (!md || md.entry_id !== e.id) return H.fail(res, 404, 'That file is gone.');
    db.prepare('UPDATE media SET hidden = 1 WHERE id = ?').run(md.id);
    entries.audit('contributor', 'removed a file', e.id, md.id);
    jobs.add('fast', 'delete-media', { id: md.id }, { runAfter: now() + 7 * 86400000 });
    H.json(res, 200, { ok: true });
  });
  route('POST', /^\/api\/my\/lost$/, async (req, res) => {
    const b = await H.readBody(req);
    const email = cleanEmail(b.email);
    if (!email) return H.fail(res, 400, "That doesn't look like an email address.");
    const ip = auth.attempt('lost:address', ipHash(H.clientIp(req)));
    const box = auth.attempt('lost:mailbox', email);
    if (ip.allowed && box.allowed) {
      const mine = entries.byEmail(email);
      if (mine.length) {
        const items = mine.map(x => ({ prompt: x.prompt, created_at: x.created_at, url: `${siteUrl()}/my/${entries.rotateManageToken(x.id)}` }));
        emails.lostLinks(email, items).catch(() => {});
      }
    }
    // The same answer whether or not that address shared anything.
    H.json(res, 200, { ok: true });
  });

  // One glass per visitor (a long-lived cookie). The per-address cap is loose on purpose:
  // a whole room on the hall's wifi at a service shares one address.
  route('POST', /^\/api\/glass$/, (req, res) => {
    if (!G.enabled(settings)) return H.fail(res, 404, 'Raising a glass is turned off.');
    if (H.readCookie(req, G.COOKIE) === '1') return H.json(res, 200, { count: G.shown(glasses()), already: true });
    if (H.limited('glass', ipHash(H.clientIp(req)), 60, 3600000)) return H.json(res, 200, { count: G.shown(glasses()) });
    const n = G.raise(db);
    H.json(res, 200, { count: G.shown(n) }, { 'Set-Cookie': H.cookie(req, G.COOKIE, '1', 10 * 365 * 86400) });
  });

  route('POST', /^\/api\/requests$/, async (req, res) => {
    if (limit(req, res, 'request', 6, 3600000)) return;
    const b = await H.readBody(req);
    const msg = String(b.message || '').trim().slice(0, 4000);
    if (!msg) return H.fail(res, 400, 'Please say what you would like changed.');
    const entryId = ID_RE.test(String(b.entry || '')) ? b.entry : null;
    db.prepare('INSERT INTO requests (id, entry_id, message, contact, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(longId(), entryId, msg, String(b.contact || '').trim().slice(0, 200) || null, now());
    entries.audit('public', 'asked for a change', entryId, null);
    for (const o of auth.owners) emails.ownerAlert(o, 'Someone asked for a change', `${entryId ? 'Memory ' + entryId + ': ' : ''}${msg}\n\nContact: ${b.contact || '(none given)'}`).catch(() => {});
    H.json(res, 200, { ok: true });
  });

  // Uploads
  route('POST', /^\/api\/uploads$/, async (req, res) => {
    const b = await H.readBody(req);
    const owner = uploadOwner(req, b);
    if (!owner) return H.fail(res, 403, 'This page has been open too long. Please reload it and add the file again.');
    if (!moderator(req) && limit(req, res, 'upload-start', 200, 3600000)) return;
    H.json(res, 200, uploads.start(b, owner));
  });
  route('GET', /^\/api\/uploads\/([\w-]+)$/, (req, res, m) => {
    const owner = uploadOwner(req, null);
    if (!owner) return H.fail(res, 403, 'Not yours.');
    H.json(res, 200, uploads.status(m[1], owner));
  });
  route('PUT', /^\/api\/uploads\/([\w-]+)$/, async (req, res, m, url) => {
    const owner = uploadOwner(req, null);
    if (!owner) return H.fail(res, 403, 'Not yours.');
    H.json(res, 200, await uploads.putChunk(m[1], req, Number(url.searchParams.get('offset')), owner));
  });
  route('POST', /^\/api\/uploads\/([\w-]+)\/complete$/, async (req, res, m) => {
    const owner = uploadOwner(req, null);
    if (!owner) return H.fail(res, 403, 'Not yours.');
    const out = await uploads.complete(m[1], owner);
    H.json(res, 200, { media: mediaShape(out.media) });
  });
  route('DELETE', /^\/api\/uploads\/([\w-]+)$/, (req, res, m) => {
    const owner = uploadOwner(req, null);
    if (!owner) return H.fail(res, 403, 'Not yours.');
    H.json(res, 200, { ok: uploads.cancel(m[1], owner) });
  });
  // Take a finished file back off the share form before the memory is saved.
  route('POST', /^\/api\/drafts\/media\/([\w-]+)\/delete$/, async (req, res, m) => {
    const b = await H.readBody(req);
    const d = draftFrom(req, b);
    const md = media.get(m[1]);
    if (!d || !md || md.draft_id !== d.id || md.entry_id) return H.fail(res, 404, 'That file is gone.');
    media.removeFiles(md);
    db.prepare('DELETE FROM media WHERE id = ?').run(md.id);
    H.json(res, 200, { ok: true });
  });
  // Is it processed yet? (thumbnails on the share form and the private page)
  route('POST', /^\/api\/media-status$/, async (req, res) => {
    const b = await H.readBody(req);
    const ids = Array.isArray(b.ids) ? b.ids.slice(0, 60).map(String) : [];
    const d = draftFrom(req, b);
    const mine = myEntryId(req);
    const mod = moderator(req);
    const out = {};
    for (const id of ids) {
      const md = media.get(id);
      if (!md) { out[id] = { status: 'gone' }; continue; }
      const ok = mod || (d && (md.draft_id === d.id || (d.entry_id && md.entry_id === d.entry_id))) || (mine && md.entry_id === mine);
      if (ok) out[id] = mediaShape(md);
    }
    H.json(res, 200, { media: out });
  });

  function mediaShape(md) {
    if (!md) return null;
    return { id: md.id, kind: md.kind, status: md.status, error: md.status === 'failed' ? md.error : null, w: md.w, h: md.h, duration: md.duration,
      thumb: md.status === 'ready' ? (md.kind === 'photo' ? `/media/${md.id}/480.jpg` : md.kind === 'video' ? `/media/${md.id}/poster-480.jpg` : null) : null };
  }

  // Media files, with access checked per file
  route('GET', /^\/media\/([\w-]{8,40})\/([\w.-]+)$/, async (req, res, m) => {
    const md = media.get(m[1]);
    const variant = m[2];
    if (!md) return notFound(req, res);
    // A backup token sees what a moderator sees (scripts/make-book.js renders the family edition with one).
    const mod = moderator(req) || (bearer(req) ? { role: 'owner' } : null);
    if (variant === 'original' || variant.startsWith('original.')) {
      if (!mod) return notFound(req, res);
      return H.serveFile(req, res, media.originalOf(md), { cache: 'private, no-store', type: md.mime, download: md.original_name || `original.${md.ext}` });
    }
    if (!media.VARIANT_RE.test(variant)) return notFound(req, res);
    let cache = null;
    if (md.purpose === 'portrait') cache = 'public, max-age=86400';
    else if (md.purpose === 'bookpdf') cache = mod ? 'private, no-store' : null;
    else if (md.entry_id) {
      const e = db.prepare('SELECT id, status, visibility FROM entries WHERE id = ?').get(md.entry_id);
      const shown = e && e.status === 'approved' && !md.hidden && md.status === 'ready';
      if (shown && e.visibility === 'public') cache = 'public, max-age=86400';
      else if (mod) cache = 'private, no-store';
      else if (shown && family(req)) cache = 'private, max-age=3600';
      else if (myEntryId(req) === md.entry_id) cache = 'private, no-store';
    } else if (mod) cache = 'private, no-store';
    else {
      // A draft's own thumbnail, for the share form while the memory isn't saved yet.
      const d = draftFrom(req, null);
      if (d && md.draft_id === d.id) cache = 'private, no-store';
    }
    if (!cache) return notFound(req, res);
    return H.serveFile(req, res, media.fileOf(md, variant), { cache });
  });

  /* ---------- sign-in ---------- */

  route('POST', /^\/auth\/start$/, async (req, res) => {
    if (!H.sameSite(req)) return H.send(res, 403, 'Forbidden');
    const b = await H.readBody(req);
    const email = cleanEmail(b.email);
    const next = String(b.next || '');
    const ctx = ctxFor(req);
    if (!email) return page(req, res, 400, views.admin.login(ctx, { email: b.email || '', error: "That doesn't look like an email address.", next }));
    const ip = auth.attempt('magic:address', ipHash(H.clientIp(req)));
    const box = auth.attempt('magic:account', email);
    if (!ip.allowed || !box.allowed) return page(req, res, 429, views.admin.login(ctx, { email, error: 'Too many sign-in emails. Please wait a few minutes.', next }));
    if (auth.member(email)) {
      const s = auth.startSignIn(email, next.startsWith('/admin') ? next : '');
      await emails.signIn(email, `${siteUrl()}/auth/verify?t=${encodeURIComponent(s.token)}`, s.code);
    }
    // Same page either way: it never says whether an address is a moderator.
    page(req, res, 200, views.admin.code(ctx, { email, next }));
  });
  route('GET', /^\/auth\/verify$/, (req, res, m, url) => {
    const t = url.searchParams.get('t') || '';
    const peek = auth.peekLink(t);
    if (!peek.ok) return message(req, res, 410, 'That sign-in link has expired', 'It may have been used already, or a newer one was sent. Ask for a new one on the sign-in page.');
    page(req, res, 200, views.admin.confirm(ctxFor(req), { token: t, email: peek.email }));
  });
  route('POST', /^\/auth\/verify$/, async (req, res) => {
    if (!H.sameSite(req)) return H.send(res, 403, 'Forbidden');
    const b = await H.readBody(req);
    const r = auth.consumeLink(b.t);
    const s = r.ok && auth.startSession(r.email);
    if (!s) return message(req, res, 410, 'That sign-in link has expired', 'Ask for a new one on the sign-in page.');
    entries.audit(s.member.email, 'signed in', null, null);
    H.send(res, 303, '', { Location: r.next || '/admin', 'Set-Cookie': H.cookie(req, MOD_COOKIE, s.token, s.maxAgeSec) });
  });
  route('POST', /^\/auth\/code$/, async (req, res) => {
    if (!H.sameSite(req)) return H.send(res, 403, 'Forbidden');
    const b = await H.readBody(req);
    const ip = auth.attempt('code:address', ipHash(H.clientIp(req)));
    if (!ip.allowed) return page(req, res, 429, views.admin.code(ctxFor(req), { email: b.email, next: b.next, error: 'Too many tries. Please wait a few minutes.' }));
    const r = auth.consumeCode(b.email, b.code);
    const s = r.ok && auth.startSession(r.email);
    if (!s) {
      const error = r.error === 'too_many' ? 'Too many wrong codes. Ask for a new email.' : r.error === 'expired' ? 'That code has expired. Ask for a new email.' : "That code isn't right. Check the newest email.";
      return page(req, res, 401, views.admin.code(ctxFor(req), { email: b.email, next: b.next, error }));
    }
    entries.audit(s.member.email, 'signed in', null, null);
    const next = String(b.next || '');
    H.send(res, 303, '', { Location: next.startsWith('/admin') ? next : (r.next || '/admin'), 'Set-Cookie': H.cookie(req, MOD_COOKIE, s.token, s.maxAgeSec) });
  });
  route('POST', /^\/auth\/logout$/, (req, res) => {
    if (!H.sameSite(req)) return H.send(res, 403, 'Forbidden');
    auth.endSession(H.readCookie(req, MOD_COOKIE));
    H.send(res, 303, '', { Location: '/', 'Set-Cookie': H.cookie(req, MOD_COOKIE, '', 0) });
  });

  /* ---------- admin ---------- */

  require('./admin')({ route, H, db, settings, entries, auth, mail, emails, media, jobs, uploads, ops, offsite, exportsApi, views, ctxFor, moderator, bearer, /* offsite: backup-now */
    siteUrl, now, newDraft, mediaShape, page, notFound, hashPasscode, portrait, glasses, err, dataDir, log });

  /* ---------- health, robots, sitemap ---------- */

  route('GET', /^\/manifest\.webmanifest$/, (req, res) => {
    H.send(res, 200, JSON.stringify({ name: settings.get('site_name'), short_name: settings.get('display_name') || 'Memorial', start_url: '/', display: 'browser',
      background_color: '#191816', theme_color: '#191816', icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }] }),
      { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  });
  route('GET', /^\/healthz$/, (req, res) => {
    let ok = false;
    try { ok = db.prepare('SELECT 1 AS ok').get().ok === 1; } catch (e) {}
    H.json(res, ok ? 200 : 503, { ok, uptime: Math.round((now() - startedAt) / 1000) });
  });
  route('GET', /^\/robots\.txt$/, (req, res) => {
    H.send(res, 200, noindex() ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nDisallow: /admin\nDisallow: /my/\nDisallow: /api/\nDisallow: /family\nSitemap: ${siteUrl()}/sitemap.xml\n`,
      { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  });
  route('GET', /^\/sitemap\.xml$/, (req, res) => {
    if (noindex()) return notFound(req, res);
    const ids = db.prepare(`SELECT e.id, e.updated_at FROM entries e WHERE ${entries.scopeWhere('public')} ORDER BY e.created_at`).all();
    const urls = ['/', '/about', '/notes', '/share'].map(p => `<url><loc>${siteUrl()}${p}</loc></url>`)
      .concat(ids.map(r => `<url><loc>${siteUrl()}/m/${r.id}</loc><lastmod>${new Date(r.updated_at).toISOString().slice(0, 10)}</lastmod></url>`));
    H.send(res, 200, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`,
      { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
  });

  /* ---------- small shared bits ---------- */

  function glasses() { return G.count(db); }
  function portrait() {
    const id = settings.get('portrait_media');
    const md = id && media.get(id);
    return md && md.status === 'ready' ? md : null;
  }
  function hashPasscode(p) {
    const salt = crypto.randomBytes(16);
    return 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(String(p).trim().toLowerCase(), salt, 32).toString('hex');
  }
  function checkPasscode(p, stored) {
    const [kind, salt, hash] = String(stored).split('$');
    if (kind !== 'scrypt') return false;
    const got = crypto.scryptSync(String(p).trim().toLowerCase(), Buffer.from(salt, 'hex'), 32);
    const want = Buffer.from(hash, 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  }

  /* ---------- static files ---------- */

  const STATIC = /^\/(css|js|fonts|vendor|img)\/[\w.\-/]+$|^\/(favicon\.ico|favicon\.svg|apple-touch-icon\.png)$/;
  async function serveStatic(req, res, pathname) {
    const file = path.join(PUBLIC_DIR, pathname);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return notFound(req, res);
    const versioned = /[?&]v=/.test(req.url);
    return H.serveFile(req, res, file, { cache: versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=3600' });
  }

  const PUBLIC_PAGE = /^\/($|(share|notes|voices|about|family|my)\/?$|m\/)/;

  /* ---------- the handler ---------- */

  function canonicalRedirect(req, res, url) {
    if (!PUBLIC_URL) return false;
    let want;
    try { want = new URL(PUBLIC_URL); } catch (e) { return false; }
    const host = String(req.headers.host || '');
    if (!host || host === want.host) return false;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return false;
    if (url.pathname === '/healthz' || url.pathname.startsWith('/api/uploads') || url.pathname.startsWith('/api/backup')) return false;
    const status = req.method === 'GET' || req.method === 'HEAD' ? (env.CANONICAL_PERMANENT === '1' ? 301 : 302) : 308;
    H.send(res, status, '', { Location: PUBLIC_URL + url.pathname + url.search });
    return true;
  }

  async function handler(req, res) {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (e) { return H.send(res, 400, 'Bad request'); }
    if (!PUBLIC_URL && req.headers.host) lastOrigin = `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`;
    securityHeaders(res);
    if (canonicalRedirect(req, res, url)) return;
    const pathname = url.pathname;
    try {
      if ((req.method === 'GET' || req.method === 'HEAD') && STATIC.test(pathname)) return await serveStatic(req, res, pathname);
      // Until a moderator has filled in /admin/setup, visitors see a short "being set up" page instead of blanks.
      if (!settings.get('setup_done') && PUBLIC_PAGE.test(pathname) && !moderator(req)) return page(req, res, 200, views.public.notReady(ctxFor(req)), { 'Cache-Control': 'no-store' });
      if (pathname.startsWith('/api/') || pathname.startsWith('/admin/api/')) { if (!apiGuard(req, res)) return; }
      for (const r of routes) {
        const method = req.method === 'HEAD' ? 'GET' : req.method;
        if (r.method !== method) continue;
        const m = r.pattern.exec(pathname);
        if (!m) continue;
        return await r.fn(req, res, m, url);
      }
      if (pathname.startsWith('/api/') || pathname.startsWith('/admin/api/')) return H.fail(res, 404, 'Not found.');
      return notFound(req, res);
    } catch (e) {
      if (pathname.startsWith('/api/') || pathname.startsWith('/admin/api/')) return err(res, e);
      if (!e.status || e.status >= 500) log.error('[app]', e && e.stack || e);
      if (!res.headersSent) return message(req, res, e.status || 500, 'Something went wrong', e.status && e.status < 500 ? e.message : 'Please try again in a moment.');
    }
  }

  // A demo site shows example memories of a made-up person, so people can see how it works. Two keys
  // must both be set, EXAMPLES=1 and NOINDEX=1, so a public site can never get them by accident.
  // Each set is added once (deleting or hiding them keeps them gone); a newer set replaces the old.
  const examplesWanted = () => env.EXAMPLES === '1' && env.NOINDEX === '1';
  async function seedExamples() {
    const ex = require('./examples');
    if (!examplesWanted() || Number(settings.get('examples_version')) >= ex.VERSION) return 0;
    ex.persona({ settings });
    await ex.portrait({ db, media, settings, jobs, dataDir });
    const old = ex.clear({ db, media });
    const n = await ex.seed({ db, media, entries, jobs, dataDir });
    settings.set('examples_version', ex.VERSION);
    log.log('[app] added ' + n + ' example memories (demo)' + (old ? ', replacing ' + old : ''));
    return n;
  }

  function start() {
    // What this server can convert, in the logs: iPhone photos need heif-dec, video and voice need ffmpeg.
    const t = media.tools || {};
    log.log(`[media] tools: ffmpeg ${t.ffmpeg ? 'yes' : 'MISSING'}, HEIC ${t.heif || 'MISSING'}, HDR video ${t.tonemap ? 'yes' : 'no'}`);
    if (!settings.get('setup_done') && !examplesWanted()) {
      log.log(`[app] this site isn't set up yet: sign in at ${siteUrl()}/admin as one of ADMIN_EMAILS${auth.owners.length ? '' : ' (none is set, so nobody can sign in)'}.`);
      if (prod && !mail.configured) log.log('[app] email is not set up. For a sign-in link, run: node scripts/sign-in-link.js');
    }
    seedExamples().catch(e => log.error('[app] could not add the example memories: ' + (e && e.message)));
    jobs.start(); ops.start();
  }
  function close() { jobs.stop(); ops.stop(); try { db.close(); } catch (e) {} }

  return { handler, start, close, seedExamples, db, settings, entries, auth, media, jobs, uploads, ops, offsite, exports: exportsApi, emails, dataDir, hashPasscode, seal };
};
