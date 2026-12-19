/* ==========================================================================
   /admin: the moderators' side. Every page and API here needs a signed-in
   moderator; a few (people, backup tokens, the originals export) need an
   owner. Also the backup API that scripts/backup-pull.ps1 uses (a token).
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const { PROMPT_KEYS } = require('./content');
const { truthy } = require('./entries');
const { PRONOUNS } = require('./words');
const opsLib = require('./ops');

module.exports = function adminRoutes(x) {
  const { route, H, db, settings, entries, auth, mail, emails, media, jobs, ops, exportsApi, views, ctxFor, moderator, bearer, siteUrl, now, newDraft, mediaShape, page, notFound, hashPasscode, portrait, dataDir } = x;

  function needMod(req, res, api) {
    const m = moderator(req);
    if (m) return m;
    if (api) H.fail(res, 401, 'Please sign in again.');
    else H.redirect(res, '/admin/login?next=' + encodeURIComponent(req.url), 302);
    return null;
  }
  // Approved memories in the book with a voice memo or video that nobody has written down yet.
  function untranscribed() {
    return db.prepare(`SELECT DISTINCT e.id, e.name, m.kind FROM entries e JOIN media m ON m.entry_id = e.id
      WHERE e.status = 'approved' AND e.book = 1 AND m.kind IN ('audio', 'video') AND m.status = 'ready' AND m.hidden = 0
        AND (m.transcript IS NULL OR TRIM(m.transcript) = '') ORDER BY e.created_at`).all();
  }

  function needOwner(req, res, api) {
    const m = needMod(req, res, api);
    if (!m) return null;
    if (m.role !== 'owner') { api ? H.fail(res, 403, 'Only an owner can do that.') : page(req, res, 403, views.public.message(ctxFor(req), { title: 'Owners only', text: 'Ask the site owner to do this one.' })); return null; }
    return m;
  }

  /* ---------- pages ---------- */

  route('GET', /^\/admin\/?$/, (req, res, m, url) => {
    const mod = needMod(req, res); if (!mod) return;
    if (!settings.get('setup_done')) return H.redirect(res, '/admin/setup', 302);
    const tab = url.searchParams.get('tab') || 'pending';
    if (tab === 'requests') {
      const requests = db.prepare("SELECT * FROM requests ORDER BY status = 'open' DESC, created_at DESC LIMIT 200").all();
      return page(req, res, 200, views.admin.requests(ctxFor(req), { requests, counts: entries.tabCounts() }));
    }
    const q = url.searchParams.get('q') || '';
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const list = entries.queue({ tab, q, offset, limit: 50 });
    page(req, res, 200, views.admin.queue(ctxFor(req), { tab, q, offset, list, counts: entries.tabCounts(), chapters: entries.chapters() }));
  });

  route('GET', /^\/admin\/e\/([2-9A-HJKMNP-TV-Z]{7})\/?$/, (req, res, m) => {
    const mod = needMod(req, res); if (!mod) return;
    const e = entries.get(m[1], 'admin');
    if (!e) return notFound(req, res);
    const revisions = db.prepare('SELECT * FROM revisions WHERE entry_id = ? ORDER BY at DESC LIMIT 100').all(e.id);
    const log = db.prepare('SELECT * FROM audit WHERE entry_id = ? ORDER BY at DESC LIMIT 100').all(e.id);
    const requests = db.prepare('SELECT * FROM requests WHERE entry_id = ? ORDER BY created_at DESC').all(e.id);
    page(req, res, 200, views.admin.editor(ctxFor(req), { e, revisions, log, requests, chapters: entries.chapters() }));
  });

  route('GET', /^\/admin\/add\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    page(req, res, 200, views.public.share(ctxFor(req), { sharing: 'open', limits: settings.get('limits'), admin: true }));
  });

  route('GET', /^\/admin\/people\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    page(req, res, 200, views.admin.people(ctxFor(req), { members: auth.members(), me: mod, tokens: mod.role === 'owner' ? auth.listTokens() : [] }));
  });

  // The first visit: a name, pronouns and dates, and the site is ready.
  route('GET', /^\/admin\/setup\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    if (settings.get('setup_done')) return H.redirect(res, '/admin/settings', 302);
    page(req, res, 200, views.admin.setup(ctxFor(req), { s: settings.all(), portrait: portrait() }));
  });

  route('GET', /^\/admin\/settings\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    page(req, res, 200, views.admin.settings(ctxFor(req), { s: settings.all(), portrait: portrait(), chapters: entries.chapters(), me: mod, glasses: require('./glasses').count(db) }));
  });

  route('GET', /^\/admin\/exports\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    const links = db.prepare("SELECT id, name, link_url, status, visibility FROM entries WHERE link_url IS NOT NULL AND status != 'withdrawn' ORDER BY created_at").all();
    const notify = db.prepare("SELECT COUNT(*) AS n FROM entries WHERE notify_book = 1 AND email IS NOT NULL AND status = 'approved'").get().n;
    const pdf = settings.get('book_pdf_media') ? media.get(settings.get('book_pdf_media')) : null;
    page(req, res, 200, views.admin.exportsPage(ctxFor(req), { exportsList: exportsApi.list(), links, me: mod, notify, pdf, elsewhere: settings.get('elsewhere') || [], untranscribed: untranscribed() }));
  });

  route('GET', /^\/admin\/health\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    page(req, res, 200, views.admin.health(ctxFor(req), { h: ops.health(), mail: { configured: mail.configured, provider: mail.provider }, failed: jobs.failed(30), failedMedia: db.prepare("SELECT id, entry_id, kind, original_name, error FROM media WHERE status = 'failed' ORDER BY created_at DESC LIMIT 50").all() }));
  });

  route('GET', /^\/admin\/audit\/?$/, (req, res, m, url) => {
    const mod = needMod(req, res); if (!mod) return;
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const rows = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 201 OFFSET ?').all(offset);
    page(req, res, 200, views.admin.audit(ctxFor(req), { rows: rows.slice(0, 200), more: rows.length > 200, offset }));
  });

  route('GET', /^\/admin\/book\/?$/, (req, res, m, url) => {
    const tok = bearer(req);
    const mod = tok ? { email: 'backup token', role: 'owner' } : needMod(req, res); if (!mod) return;
    const edition = url.searchParams.get('edition') === 'family' ? 'family' : 'public';
    const trim = ['kdp', 'lulu', 'letter'].includes(url.searchParams.get('trim')) ? url.searchParams.get('trim') : 'kdp';
    const html = require('./book').render({
      entries, settings, siteUrl, edition, trim, portrait: portrait(), glasses: require('./glasses').bookTotal(db, settings), check: url.searchParams.get('check') === '1', bleed: url.searchParams.get('bleed') === '1', large: url.searchParams.get('type') === 'large',
      asset: ctxFor(req).asset, mediaUrl: (md, variant) => `/media/${md.id}/${variant}?v=${md.rotate}`
    });
    H.htmlPage(res, 200, html, { 'Cache-Control': 'no-store' });
  });

  // The print cover for KDP or Lulu, sized from the page count (the book preview links here with it filled in).
  route('GET', /^\/admin\/book\/cover\/?$/, (req, res, m, url) => {
    const tok = bearer(req);
    const mod = tok ? { email: 'backup token', role: 'owner' } : needMod(req, res); if (!mod) return;
    const q = Object.fromEntries(url.searchParams);
    const html = require('./cover').render(Object.assign(q, {
      settings, siteUrl, portrait: portrait(), asset: ctxFor(req).asset, mediaUrl: (md, variant) => `/media/${md.id}/${variant}?v=${md.rotate}`
    }));
    H.htmlPage(res, 200, html, { 'Cache-Control': 'no-store' });
  });

  // Arrange the memories in the book by hand: every chapter, family-only memories included (and marked).
  route('GET', /^\/admin\/book\/arrange\/?$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    page(req, res, 200, views.admin.arrange(ctxFor(req), { chapters: require('./book').bookChapters(entries, settings, 'family'), order: settings.get('book_order') }));
  });
  route('POST', /^\/admin\/api\/book-arrange$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    if (!Array.isArray(b.ids) || !b.ids.length) return H.fail(res, 400, 'There is nothing in the book to arrange yet.');
    const placed = entries.setBookPositions(b.ids);
    settings.set('book_order', 'hand');
    entries.audit(mod.email, 'arranged the book', null, { memories: placed });
    H.json(res, 200, { ok: true, placed });
  });

  route('GET', /^\/admin\/exports\/([\w-]+)\/([\w.\-]+)$/, (req, res, m) => {
    const x = exportsApi.get(m[1]);
    const tok = bearer(req);
    const mod = tok ? { role: 'owner' } : needMod(req, res); if (!mod) return;
    if (!x) return notFound(req, res);
    if (x.kind === 'originals' && mod.role !== 'owner') return notFound(req, res);
    const file = exportsApi.fileFor(m[1], m[2]);
    if (!file) return notFound(req, res);
    return H.serveFile(req, res, file, { cache: 'private, no-store', download: m[2], headers: { 'X-Accel-Buffering': 'no' } });
  });

  route('GET', /^\/admin\/memories\.csv$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    const rows = db.prepare("SELECT * FROM entries WHERE status != 'withdrawn' ORDER BY created_at").all();
    const all = entries.mediaFor(rows.map(r => r.id), 'admin');
    const csv = exportsApi.entriesCsv(rows.map(r => Object.assign(r, { media: all.get(r.id) || [] })), { private: mod.role === 'owner' });
    H.send(res, 200, csv, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${settings.fileBase()}-memories-${new Date(now()).toISOString().slice(0, 10)}.csv"` });
  });

  /* ---------- APIs ---------- */

  route('POST', /^\/admin\/api\/e\/([2-9A-HJKMNP-TV-Z]{7})\/action$/, async (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const before = entries.get(m[1], 'admin');
    if (!before) return H.fail(res, 404, 'No such memory.');
    let e;
    if (b.action === 'chapter') e = entries.moderatorEdit(m[1], { chapter: b.chapter }, mod.email);
    else e = entries.moderate(m[1], b.action, mod.email);
    if (b.action === 'approve' && !before.approved_at && e.email) emails.approved(e, `${siteUrl()}/m/${e.id}`).catch(() => {});
    H.json(res, 200, { ok: true, status: e.status, featured: !!e.featured, chapter: e.chapter || e.prompt });
  });

  route('POST', /^\/admin\/api\/e\/([2-9A-HJKMNP-TV-Z]{7})\/edit$/, async (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const fields = {};
    for (const k of ['body', 'title', 'name', 'relationship', 'chapter', 'year', 'place', 'event', 'link', 'note', 'visibility', 'book']) if (k in b) fields[k] = b[k];
    const e = entries.moderatorEdit(m[1], fields, mod.email);
    H.json(res, 200, { ok: true, entry: { id: e.id, status: e.status, visibility: e.visibility, book: e.book } });
  });

  route('POST', /^\/admin\/api\/bulk$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const ids = Array.isArray(b.ids) ? b.ids.slice(0, 200).map(String) : [];
    if (!['approve', 'hide', 'pending'].includes(b.action)) return H.fail(res, 400, 'Unknown action.');
    let n = 0;
    for (const id of ids) {
      const before = entries.get(id, 'admin');
      if (!before || before.status === 'withdrawn') continue;
      const e = entries.moderate(id, b.action, mod.email);
      if (b.action === 'approve' && !before.approved_at && e.email) emails.approved(e, `${siteUrl()}/m/${e.id}`).catch(() => {});
      n++;
    }
    H.json(res, 200, { ok: true, n });
  });

  route('POST', /^\/admin\/api\/media\/([\w-]+)$/, async (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const md = media.get(m[1]);
    if (!md) return H.fail(res, 404, 'That file is gone.');
    const b = await H.readBody(req);
    const sets = [], args = [];
    for (const k of ['alt', 'caption', 'transcript']) if (k in b) { sets.push(k + ' = ?'); args.push(String(b[k] || '').trim().slice(0, k === 'transcript' ? 20000 : 1000) || null); }
    if ('hidden' in b) { sets.push('hidden = ?'); args.push(truthy(b.hidden) ? 1 : 0); }
    let reprocess = false;
    if ('rotate' in b && md.kind === 'photo') {
      const r = ((Number(b.rotate) % 360) + 360) % 360;
      if ([0, 90, 180, 270].includes(r) && r !== md.rotate) { sets.push("rotate = ?, status = 'processing'"); args.push(r); reprocess = true; }
    }
    if (!sets.length) return H.json(res, 200, { ok: true, media: mediaShape(md) });
    db.prepare(`UPDATE media SET ${sets.join(', ')} WHERE id = ?`).run(...args, md.id);
    if (reprocess) jobs.add(media.laneFor(md), 'media', { id: md.id });
    entries.audit(mod.email, 'edited a file', md.entry_id, { media: md.id, fields: Object.keys(b) });
    H.json(res, 200, { ok: true, media: mediaShape(media.get(md.id)) });
  });

  route('POST', /^\/admin\/api\/media\/([\w-]+)\/retry$/, (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const md = media.get(m[1]);
    if (!md) return H.fail(res, 404, 'That file is gone.');
    db.prepare("UPDATE media SET status = 'processing', error = NULL WHERE id = ?").run(md.id);
    jobs.add(media.laneFor(md), 'media', { id: md.id });
    H.json(res, 200, { ok: true });
  });

  route('POST', /^\/admin\/api\/media\/([\w-]+)\/delete$/, (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const md = media.get(m[1]);
    if (!md) return H.fail(res, 404, 'That file is gone.');
    db.prepare('UPDATE media SET hidden = 1 WHERE id = ?').run(md.id);
    entries.audit(mod.email, 'deleted a file', md.entry_id, { media: md.id, name: md.original_name });
    jobs.add('fast', 'delete-media', { id: md.id });
    H.json(res, 200, { ok: true });
  });

  route('POST', /^\/admin\/api\/media-order$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const ids = Array.isArray(b.ids) ? b.ids.map(String) : [];
    ids.forEach((id, i) => db.prepare('UPDATE media SET position = ? WHERE id = ? AND entry_id = ?').run(i, id, String(b.entry || '')));
    entries.audit(mod.email, 'reordered files', String(b.entry || ''), null);
    H.json(res, 200, { ok: true });
  });

  route('POST', /^\/admin\/api\/drafts$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const purpose = ['portrait', 'bookpdf'].includes(b.purpose) ? b.purpose : 'entry';
    H.json(res, 200, newDraft(req, purpose, mod.email));
  });

  route('POST', /^\/admin\/api\/requests\/([\w-]+)\/done$/, (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    db.prepare("UPDATE requests SET status = 'done', handled_by = ?, handled_at = ? WHERE id = ?").run(mod.email, now(), m[1]);
    H.json(res, 200, { ok: true });
  });

  route('POST', /^\/admin\/api\/moderators$/, async (req, res) => {
    const mod = needOwner(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const member = auth.invite(b.email, b.name, b.role, mod.email);
    entries.audit(mod.email, 'invited a moderator', null, { email: member.email, role: member.role });
    if (b.send !== false) await emails.invite(member.email, mod.name || mod.email, member.name);
    H.json(res, 200, { ok: true });
  });
  route('POST', /^\/admin\/api\/moderators\/remove$/, async (req, res) => {
    const mod = needOwner(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    if (String(b.email || '').toLowerCase() === mod.email) return H.fail(res, 400, "You can't remove yourself.");
    auth.remove(b.email);
    entries.audit(mod.email, 'removed a moderator', null, { email: b.email });
    H.json(res, 200, { ok: true });
  });
  route('POST', /^\/admin\/api\/me$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    auth.setPrefs(mod.email, { alerts: b.alerts, name: b.name });
    H.json(res, 200, { ok: true });
  });

  const TEXT_SETTINGS = { tagline: 400, intro: 3000, about_md: 20000, service_md: 6000, fund_label: 120, fund_url: 500, book_title: 120, book_subtitle: 200,
    book_dedication: 1000, book_foreword: 20000, book_imprint: 2000, book_closing: 300, book_back_text: 1500, share_intro: 1000, site_about: 1000, notes_title: 80, notes_intro: 1000, display_name: 80, full_name: 120, short_name: 40, site_name: 120, hometown: 120, born: 10, died: 10, deadline: 10 };
  route('POST', /^\/admin\/api\/settings$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req, 256 * 1024);
    const changed = [];
    for (const [k, max] of Object.entries(TEXT_SETTINGS)) {
      if (!(k in b)) continue;
      let v = String(b[k] == null ? '' : b[k]).trim().slice(0, max);
      // The name is in every page title, so it can't be emptied; an empty site name goes back to "Remembering …".
      if (!v && k === 'display_name') return H.fail(res, 400, 'Please add the name people knew.');
      if (!v && k === 'site_name') { settings.reset(k); changed.push(k); continue; }
      if (k === 'fund_url' && v && !/^https?:\/\//i.test(v)) v = 'https://' + v;
      if ((k === 'deadline' || k === 'born' || k === 'died') && v && !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(v)) return H.fail(res, 400, 'Dates look like 2027-01-31.');
      settings.set(k, v);
      changed.push(k);
    }
    if ('pronouns' in b) { settings.set('pronouns', Object.hasOwn(PRONOUNS, b.pronouns) ? b.pronouns : 'they'); changed.push('pronouns'); }
    if (truthy(b.setup_done)) {
      if (!settings.get('display_name')) return H.fail(res, 400, 'Please add the name people knew.');
      settings.set('setup_done', true); changed.push('setup_done');
    }
    if (Array.isArray(b.relationships)) { settings.setRelationships(b.relationships); changed.push('relationships'); }
    if ('places' in b) {
      const lines = Array.isArray(b.places) ? b.places : String(b.places || '').split('\n');
      settings.set('places', [...new Set(lines.map(p => String(p).trim().slice(0, 120)).filter(Boolean))].slice(0, 100)); changed.push('places');
    }
    if ('after_deadline' in b) { settings.set('after_deadline', b.after_deadline === 'closed' ? 'closed' : 'late'); changed.push('after_deadline'); }
    if ('noindex' in b) { settings.set('noindex', truthy(b.noindex)); changed.push('noindex'); }
    if ('book_portrait' in b) { settings.set('book_portrait', truthy(b.book_portrait)); changed.push('book_portrait'); }
    if ('book_order' in b) { settings.set('book_order', ['featured', 'shared', 'year', 'hand'].includes(b.book_order) ? b.book_order : 'featured'); changed.push('book_order'); }
    if ('book_chapters_on_right' in b) { settings.set('book_chapters_on_right', truthy(b.book_chapters_on_right)); changed.push('book_chapters_on_right'); }
    if ('glass_enabled' in b) { settings.set('glass_enabled', truthy(b.glass_enabled)); changed.push('glass_enabled'); }
    if ('final_domain' in b) { settings.set('final_domain', truthy(b.final_domain)); changed.push('final_domain'); }
    if (Array.isArray(b.elsewhere)) {
      settings.set('elsewhere', b.elsewhere.slice(0, 50).map(l => ({ title: String(l.title || '').trim().slice(0, 200), by: String(l.by || '').trim().slice(0, 120),
        url: /^https?:\/\//i.test(String(l.url || '').trim()) ? String(l.url).trim().slice(0, 500) : '' })).filter(l => l.title && l.url));
      changed.push('elsewhere');
    }
    if (Array.isArray(b.timeline)) {
      settings.set('timeline', b.timeline.slice(0, 60).map(t => ({ year: String(t.year || '').trim().slice(0, 20), text: String(t.text || '').trim().slice(0, 500) })).filter(t => t.text));
      changed.push('timeline');
    }
    if (b.chapter_titles && typeof b.chapter_titles === 'object') {
      const out = {};
      for (const k of PROMPT_KEYS) { const v = String(b.chapter_titles[k] || '').trim().slice(0, 80); if (v) out[k] = v; }
      settings.set('chapter_titles', out); changed.push('chapter_titles');
    }
    if (Array.isArray(b.chapter_order)) { settings.set('chapter_order', b.chapter_order.filter(k => PROMPT_KEYS.includes(k))); changed.push('chapter_order'); }
    if ('family_passcode' in b) {
      const p = String(b.family_passcode || '').trim();
      if (p && p.length < 4) return H.fail(res, 400, 'Make the family passcode at least 4 characters.');
      settings.set('family_passcode_hash', p ? hashPasscode(p) : '');
      changed.push('family_passcode');
    }
    if (b.limits && typeof b.limits === 'object') {
      if (mod.role !== 'owner') return H.fail(res, 403, 'Only an owner can change upload limits.');
      const cur = settings.get('limits'), out = Object.assign({}, cur);
      for (const k of Object.keys(cur)) if (k in b.limits) { const n = Number(b.limits[k]); if (Number.isFinite(n) && n >= 0) out[k] = n; }
      settings.set('limits', out); changed.push('limits');
    }
    entries.audit(mod.email, 'changed settings', null, changed);
    H.json(res, 200, { ok: true, changed });
  });

  route('POST', /^\/admin\/api\/portrait$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const md = media.get(b.media);
    if (!md || md.purpose !== 'portrait') return H.fail(res, 400, 'Upload the picture first.');
    settings.set('portrait_media', md.id);
    entries.audit(mod.email, 'changed the portrait', null, md.id);
    H.json(res, 200, { ok: true });
  });

  route('POST', /^\/admin\/api\/book-pdf$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const md = media.get(b.media);
    if (!md || md.purpose !== 'bookpdf') return H.fail(res, 400, 'Upload the PDF first.');
    settings.set('book_pdf_media', md.id);
    entries.audit(mod.email, 'saved the book PDF', null, md.id);
    H.json(res, 200, { ok: true });
  });

  route('GET', /^\/admin\/book\.pdf$/, (req, res) => {
    const mod = needMod(req, res); if (!mod) return;
    const md = settings.get('book_pdf_media') && media.get(settings.get('book_pdf_media'));
    if (!md) return notFound(req, res);
    return H.serveFile(req, res, media.originalOf(md), { cache: 'private, no-store', download: `${settings.fileBase()}-book.pdf`, type: 'application/pdf' });
  });

  route('POST', /^\/admin\/api\/exports$/, async (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    if (b.kind === 'originals' && mod.role !== 'owner') return H.fail(res, 403, 'Only an owner can export the originals.');
    const xp = exportsApi.create(b.kind, b.edition, mod.email);
    entries.audit(mod.email, 'started an export', null, { kind: xp.kind, edition: xp.edition });
    H.json(res, 200, { ok: true, export: xp });
  });
  route('GET', /^\/admin\/api\/exports$/, (req, res) => {
    const mod = needMod(req, res, true); if (!mod) return;
    H.json(res, 200, { exports: exportsApi.list() });
  });
  route('POST', /^\/admin\/api\/exports\/([\w-]+)\/delete$/, (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    exportsApi.remove(m[1]);
    H.json(res, 200, { ok: true });
  });

  route('POST', /^\/admin\/api\/notify-book$/, async (req, res) => {
    const mod = needOwner(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const msg = String(b.message || '').trim().slice(0, 4000);
    if (!msg) return H.fail(res, 400, 'Write the message first.');
    const link = /^https?:\/\//.test(String(b.link || '')) ? String(b.link) : '';
    const people = db.prepare("SELECT id, name, email FROM entries WHERE notify_book = 1 AND email IS NOT NULL AND status = 'approved'").all();
    const seen = new Set();
    let sent = 0;
    for (const p of people) {
      if (seen.has(p.email)) continue;
      seen.add(p.email);
      const r = await emails.bookReady(p, msg, link);
      if (r.ok) { sent++; db.prepare('UPDATE entries SET notify_book = 0 WHERE email = ?').run(p.email); }
    }
    entries.audit(mod.email, 'emailed book news', null, { sent, of: seen.size });
    H.json(res, 200, { ok: true, sent, of: seen.size });
  });

  route('POST', /^\/admin\/api\/jobs\/(\d+)\/retry$/, (req, res, m) => {
    const mod = needMod(req, res, true); if (!mod) return;
    jobs.retry(Number(m[1]));
    H.json(res, 200, { ok: true });
  });
  route('POST', /^\/admin\/api\/backup-now$/, (req, res) => {
    const mod = needOwner(req, res, true); if (!mod) return;
    // Today's copy may exist already: make a fresh one by moving it aside.
    const last = ops.lastBackup();
    if (last && new Date(last.at).toISOString().slice(0, 10) === new Date(now()).toISOString().slice(0, 10)) {
      fs.rmSync(last.path, { force: true }); fs.rmSync(last.path + '.offsite', { force: true });
    }
    ops.backup();
    if (x.offsite && x.offsite.on) jobs.add('offsite', 'offsite-db', {}, { dedupe: true });
    entries.audit(mod.email, 'made a backup', null, null);
    H.json(res, 200, { ok: true, last: ops.lastBackup() });
  });
  route('POST', /^\/admin\/api\/tokens$/, async (req, res) => {
    const mod = needOwner(req, res, true); if (!mod) return;
    const b = await H.readBody(req);
    const tok = auth.newBackupToken(b.label || 'Backup on my computer', mod.email);
    entries.audit(mod.email, 'made a backup token', null, { label: b.label });
    H.json(res, 200, { ok: true, token: tok });
  });
  route('POST', /^\/admin\/api\/tokens\/([\w-]+)\/revoke$/, (req, res, m) => {
    const mod = needOwner(req, res, true); if (!mod) return;
    auth.revokeToken(m[1]);
    entries.audit(mod.email, 'revoked a backup token', null, m[1]);
    H.json(res, 200, { ok: true });
  });

  /* ---------- the backup API (scripts/backup-pull.ps1) ---------- */

  function needToken(req, res) {
    const t = bearer(req);
    if (!t) { H.fail(res, 401, 'A backup token is needed.'); return null; }
    return t;
  }
  route('GET', /^\/api\/backup\/manifest$/, (req, res) => {
    if (!needToken(req, res)) return;
    const last = ops.lastBackup();
    const rows = db.prepare("SELECT m.id, m.entry_id, m.purpose, m.kind, m.ext, m.size, m.sha256, m.created_at FROM media m ORDER BY m.created_at").all();
    H.json(res, 200, {
      at: new Date(now()).toISOString(),
      db: last ? { file: last.file, bytes: last.bytes, url: '/api/backup/db/' + last.file } : null,
      media: rows.map(r => Object.assign(r, { url: `/api/backup/media/${r.id}` }))
    });
  });
  route('GET', /^\/api\/backup\/db\/(memorial-\d{4}-\d{2}-\d{2}\.db)$/, (req, res, m) => {
    if (!needToken(req, res)) return;
    return H.serveFile(req, res, path.join(opsLib.backupDir(dataDir), m[1]), { cache: 'private, no-store', download: m[1], headers: { 'X-Accel-Buffering': 'no' } });
  });
  route('GET', /^\/api\/backup\/media\/([\w-]+)$/, (req, res, m) => {
    if (!needToken(req, res)) return;
    const md = media.get(m[1]);
    if (!md) return H.fail(res, 404, 'Gone.');
    return H.serveFile(req, res, media.originalOf(md), { cache: 'private, no-store', type: md.mime || 'application/octet-stream', headers: { 'X-Accel-Buffering': 'no' } });
  });
};
