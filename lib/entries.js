/* ==========================================================================
   Memories: creating them, changing them, and, above all, deciding who sees
   what. Every page, API, feed, export and book asks this file; nothing else
   writes its own WHERE clause for visibility.

   scope 'public'  the wall, entry pages, the API, sitemap, OG tags, public book/archive
                   approved AND visibility = 'public'
   scope 'family'  the family room, family book/archive: every approved memory
   scope 'admin'   moderators: everything except what the caller filters
   Media shown in public/family scope: ready and not hidden.
   Books add the book flag on top of their edition's scope.
   ========================================================================== */

'use strict';

const { PROMPTS, PROMPT_KEYS, shortId, token, hashToken, DEFAULT_CHAPTER_ORDER } = require('./content');
const { tx } = require('./db');

const LIMITS = { name: 80, title: 120, body: 20000, place: 120, event: 120, link: 500, email: 254, note: 4000 };

function bad(msg) { return Object.assign(new Error(msg), { status: 400 }); }
function clean(v, max) { return String(v == null ? '' : v).replace(/\u0000/g, '').trim().slice(0, max); }
function cleanEmail(v) {
  const e = clean(v, LIMITS.email).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : '';
}
function cleanLink(v) {
  const s = clean(v, LIMITS.link);
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s);
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null;
    return u.toString();
  } catch (e) { return null; }
}
const truthy = v => v === true || v === 1 || v === '1' || v === 'on' || v === 'true' || v === 'yes';

function scopeWhere(scope, a) {
  a = a || 'e';
  if (scope === 'public') return `${a}.status = 'approved' AND ${a}.visibility = 'public'`;
  if (scope === 'family') return `${a}.status = 'approved'`;
  return '1 = 1';
}
function mediaWhere(scope, a) {
  a = a || 'm';
  if (scope === 'public' || scope === 'family') return `${a}.status = 'ready' AND ${a}.hidden = 0`;
  return '1 = 1';
}

// What a page or API may know about a memory. Never the email, IP hash, token, notes or flags.
function publicShape(e) {
  return {
    id: e.id, name: e.name, relationship: e.relationship, prompt: e.prompt, chapter: e.chapter || e.prompt,
    title: e.title || '', body: e.body, year: e.year, place: e.place || '', event: e.event || '', link_url: e.link_url || '',
    visibility: e.visibility, featured: !!e.featured, created_at: e.created_at
  };
}

module.exports = function createEntries({ db, settings, now, onAudit }) {
  now = now || Date.now;
  const audit = (actor, action, entryId, detail) => {
    db.prepare('INSERT INTO audit (at, actor, action, entry_id, detail) VALUES (?, ?, ?, ?, ?)')
      .run(now(), actor, action, entryId || null, detail == null ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)));
    if (onAudit) onAudit(actor, action, entryId, detail);
  };
  const revise = (entryId, actor, field, before, after) => {
    if (String(before == null ? '' : before) === String(after == null ? '' : after)) return;
    db.prepare('INSERT INTO revisions (entry_id, at, actor, field, before, after) VALUES (?, ?, ?, ?, ?, ?)')
      .run(entryId, now(), actor, field, before == null ? null : String(before), after == null ? null : String(after));
  };

  /* ---------- chapters ---------- */

  function chapterTitle(key) {
    const custom = (settings.get('chapter_titles') || {})[key];
    return custom || settings.prompt(key).chapter;
  }
  function chapterOrder() {
    const saved = (settings.get('chapter_order') || []).filter(k => PROMPT_KEYS.includes(k));
    for (const k of DEFAULT_CHAPTER_ORDER) if (!saved.includes(k)) saved.push(k);
    return saved;
  }
  function chapters() { return chapterOrder().map(key => ({ key, title: chapterTitle(key), prompt: settings.prompt(key) })); }

  // May a memory have this relationship? Retired ones still count, for memories that already have them.
  const knownRel = key => settings.knownRelationships().some(x => x.key === key);

  /* ---------- reading ---------- */

  function mediaFor(ids, scope) {
    const out = new Map(ids.map(id => [id, []]));
    if (!ids.length) return out;
    const rows = db.prepare(`SELECT m.* FROM media m WHERE m.entry_id IN (${ids.map(() => '?').join(',')}) AND ${mediaWhere(scope)}
      ORDER BY m.position, m.created_at`).all(...ids);
    for (const m of rows) out.get(m.entry_id).push(m);
    return out;
  }

  function withMedia(rows, scope) {
    const media = mediaFor(rows.map(r => r.id), scope);
    return rows.map(r => Object.assign({}, r, { media: media.get(r.id) || [] }));
  }

  const HAS = { photo: 'photo', voice: 'audio', video: 'video' };

  function filters(opts, args) {
    const where = [scopeWhere(opts.scope)];
    if (opts.chapter && PROMPT_KEYS.includes(opts.chapter)) { where.push('COALESCE(e.chapter, e.prompt) = ?'); args.push(opts.chapter); }
    if (opts.rel && knownRel(opts.rel)) { where.push('e.relationship = ?'); args.push(opts.rel); }
    if (opts.has && HAS[opts.has]) {
      where.push(`EXISTS (SELECT 1 FROM media m WHERE m.entry_id = e.id AND m.kind = ? AND ${mediaWhere(opts.scope)})`);
      args.push(HAS[opts.has]);
    }
    if (opts.featured) where.push('e.featured = 1');
    if (opts.visibility) { where.push('e.visibility = ?'); args.push(opts.visibility); }
    if (opts.book) where.push('e.book = 1');
    return where.join(' AND ');
  }

  // The wall. sort: 'newest' | 'shuffle' (seeded, so "load more" pages don't repeat).
  function list(opts) {
    opts = Object.assign({ scope: 'public', limit: 24, offset: 0, sort: 'newest' }, opts);
    const args = [];
    const where = filters(opts, args);
    const seed = Math.abs(Number(opts.seed) | 0) % 999983 || 7919;
    const order = opts.sort === 'shuffle' ? `((e.rowid * ${seed}) % 1000003)` :
      opts.featured ? 'e.rank, COALESCE(e.approved_at, e.created_at) DESC' : 'e.created_at DESC, e.id';
    const limit = Math.max(1, Math.min(100, opts.limit | 0));
    const rows = db.prepare(`SELECT e.* FROM entries e WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit + 1, Math.max(0, opts.offset | 0));
    const more = rows.length > limit;
    return { entries: withMedia(rows.slice(0, limit), opts.scope), more };
  }

  function count(opts) {
    const args = [];
    const where = filters(Object.assign({ scope: 'public' }, opts), args);
    return db.prepare(`SELECT COUNT(*) AS n FROM entries e WHERE ${where}`).get(...args).n;
  }

  // "212 memories from 140 people".
  function totals(scope) {
    const r = db.prepare(`SELECT COUNT(*) AS memories, COUNT(DISTINCT lower(trim(e.name))) AS people FROM entries e WHERE ${scopeWhere(scope)}`).get();
    return { memories: r.memories, people: r.people };
  }

  function get(id, scope) {
    const e = db.prepare(`SELECT e.* FROM entries e WHERE e.id = ? AND ${scopeWhere(scope || 'admin')}`).get(String(id || ''));
    return e ? withMedia([e], scope || 'admin')[0] : null;
  }

  // What a QR code or link to /m/:id should do: show it, ask for the family passcode, or say it's gone.
  function lookup(id) {
    const e = db.prepare('SELECT id, status, visibility FROM entries WHERE id = ?').get(String(id || ''));
    if (!e || e.status !== 'approved') return 'missing';
    return e.visibility === 'public' ? 'public' : 'family';
  }

  function byManageToken(raw) {
    if (!raw || String(raw).length > 100) return null;
    const e = db.prepare("SELECT * FROM entries WHERE manage_token_hash = ? AND status != 'withdrawn'").get(hashToken(raw));
    return e ? withMedia([e], 'admin')[0] : null;
  }

  // Every memory in a book edition, in chapter order, oldest first inside a chapter.
  function bookEntries(edition) {
    const scope = edition === 'family' ? 'family' : 'public';
    const rows = db.prepare(`SELECT e.* FROM entries e WHERE ${scopeWhere(scope)} AND e.book = 1 ORDER BY e.created_at`).all();
    const order = chapterOrder();
    const all = withMedia(rows, scope);
    return order.map(key => ({ key, title: chapterTitle(key), entries: all.filter(e => (e.chapter || e.prompt) === key) }))
      .filter(c => c.entries.length);
  }

  // The book arranged by hand: ids in reading order, across every chapter. Only memories in the book move;
  // anything else in the list is ignored. Returns how many were placed.
  function setBookPositions(ids) {
    const list = (Array.isArray(ids) ? ids : []).slice(0, 5000).map(String);
    return tx(db, () => {
      const upd = db.prepare("UPDATE entries SET book_pos = ? WHERE id = ? AND book = 1 AND status = 'approved'");
      let n = 0;
      list.forEach((id, i) => { n += Number(upd.run(i + 1, id).changes); });
      return n;
    });
  }

  // Every memory an archive edition holds (book flag not needed: the archive keeps everything shared).
  function archiveEntries(edition) {
    const scope = edition === 'family' ? 'family' : 'public';
    const rows = db.prepare(`SELECT e.* FROM entries e WHERE ${scopeWhere(scope)} ORDER BY e.created_at`).all();
    return withMedia(rows, scope);
  }

  /* ---------- creating ---------- */

  // fields: what the share form sent. ctx: { ipHash, draft, flag, moderator }.
  // Returns { entry, manageToken }.
  function create(fields, ctx) {
    ctx = ctx || {};
    const name = clean(fields.name, LIMITS.name);
    if (!name) throw bad('Please add your name (or how people knew you).');
    const relationship = settings.relationships().some(x => x.key === fields.relationship) ? fields.relationship : '';
    if (!relationship) throw bad(`Please say how you knew ${settings.words().first}.`);
    const prompt = PROMPT_KEYS.includes(fields.prompt) ? fields.prompt : 'free';
    const body = clean(fields.body, LIMITS.body);
    const link = cleanLink(fields.link);
    if (link === null) throw bad("That link doesn't look right. It should start with https://");
    const year = fields.year ? Number(fields.year) : null;
    const thisYear = new Date(now()).getFullYear();
    if (year != null && (!Number.isInteger(year) || year < 1900 || year > thisYear)) throw bad('That year looks off.');
    const email = fields.email ? cleanEmail(fields.email) : '';
    if (fields.email && clean(fields.email, 300) && !email) throw bad("That email address doesn't look right.");
    const visibility = fields.visibility === 'family' || truthy(fields.familyOnly) ? 'family' : 'public';
    const book = fields.book === undefined ? 1 : (truthy(fields.book) ? 1 : 0);
    const rights = truthy(fields.rights) ? 1 : 0;
    const mediaCount = ctx.draft ? db.prepare('SELECT COUNT(*) AS n FROM media WHERE draft_id = ?').get(ctx.draft.id).n : 0;
    const pendingUploads = ctx.draft ? db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE draft_id = ? AND completed_at IS NULL').get(ctx.draft.id).n : 0;
    if (!body && !link && !mediaCount && !pendingUploads) throw bad('Write something, record a voice memo, or add a photo or video.');
    if ((mediaCount || pendingUploads) && !rights) throw bad('Please tick the box saying you have the rights to share these photos and videos.');

    const t = now();
    const manage = token();
    let id;
    return tx(db, () => {
      do { id = shortId(7); } while (db.prepare('SELECT 1 FROM entries WHERE id = ?').get(id));
      db.prepare(`INSERT INTO entries (id, status, name, relationship, prompt, title, body_original, body, year, place, event, link_url,
          email, visibility, book, consent_rights, notify_book, on_behalf_of, note, flag, manage_token_hash, ip_hash, draft_id, created_at, updated_at)
        VALUES (?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, name, relationship, prompt, clean(fields.title, LIMITS.title) || null, body, body, year,
          clean(fields.place, LIMITS.place) || null, clean(fields.event, LIMITS.event) || null, link || null,
          email || null, visibility, book, rights, email && truthy(fields.notify) ? 1 : 0,
          ctx.moderator || null, ctx.moderator ? clean(fields.note, LIMITS.note) || null : null, ctx.flag || null,
          hashToken(manage), ctx.ipHash || null, ctx.draft ? ctx.draft.id : null, t, t);
      if (ctx.draft) {
        db.prepare('UPDATE drafts SET entry_id = ? WHERE id = ?').run(id, ctx.draft.id);
        db.prepare('UPDATE media SET entry_id = ?, draft_id = NULL WHERE draft_id = ?').run(id, ctx.draft.id);
        db.prepare('UPDATE uploads SET entry_id = ? WHERE draft_id = ?').run(id, ctx.draft.id);
      }
      audit(ctx.moderator || 'public', ctx.moderator ? 'added on behalf' : 'submitted', id, ctx.flag ? { flag: ctx.flag } : null);
      return { entry: get(id, 'admin'), manageToken: manage };
    });
  }

  /* ---------- the contributor's own changes (through their private link) ---------- */

  function contributorUpdate(entry, fields) {
    const t = now();
    return tx(db, () => {
      const cur = db.prepare('SELECT * FROM entries WHERE id = ?').get(entry.id);
      if (!cur || cur.status === 'withdrawn') throw Object.assign(new Error('That memory is no longer here.'), { status: 404 });
      const sets = [], args = [];
      const put = (col, val) => {
        if (String(cur[col] == null ? '' : cur[col]) === String(val == null ? '' : val)) return;
        sets.push(col + ' = ?'); args.push(val); revise(cur.id, 'contributor', col, cur[col], val);
      };
      if ('body' in fields) {
        const body = clean(fields.body, LIMITS.body);
        if (cur.status === 'approved') {
          // An approved memory stays as it is until a moderator looks at the edit.
          if (body !== cur.body) { sets.push('pending_body = ?, pending_at = ?'); args.push(body, t); }
        } else if (body !== cur.body) { put('body', body); }
      }
      if ('name' in fields) { const n = clean(fields.name, LIMITS.name); if (n) put('name', n); }
      if ('visibility' in fields) put('visibility', fields.visibility === 'family' ? 'family' : 'public');
      if ('book' in fields) put('book', truthy(fields.book) ? 1 : 0);
      if ('notify' in fields) put('notify_book', truthy(fields.notify) && cur.email ? 1 : 0);
      if ('rights' in fields && truthy(fields.rights)) put('consent_rights', 1);
      if (!sets.length) return get(cur.id, 'admin');
      sets.push('updated_at = ?'); args.push(t);
      db.prepare(`UPDATE entries SET ${sets.join(', ')} WHERE id = ?`).run(...args, cur.id);
      audit('contributor', 'edited', cur.id, Object.keys(fields));
      return get(cur.id, 'admin');
    });
  }

  function withdraw(entry) {
    const t = now();
    db.prepare("UPDATE entries SET status = 'withdrawn', withdrawn_at = ?, featured = 0, updated_at = ? WHERE id = ?").run(t, t, entry.id);
    audit('contributor', 'withdrew', entry.id);
  }

  // A fresh private link (the old one stops working). For "Lost your link?".
  function rotateManageToken(id) {
    const manage = token();
    db.prepare('UPDATE entries SET manage_token_hash = ? WHERE id = ?').run(hashToken(manage), id);
    return manage;
  }

  function byEmail(email) {
    email = cleanEmail(email);
    if (!email) return [];
    return db.prepare("SELECT id, name, prompt, status, created_at FROM entries WHERE email = ? AND status != 'withdrawn' ORDER BY created_at").all(email);
  }

  /* ---------- moderators ---------- */

  // action: approve | hide | pending | feature | unfeature | approve-edit | reject-edit | restore
  function moderate(id, action, actor, extra) {
    const t = now();
    return tx(db, () => {
      const e = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
      if (!e) throw Object.assign(new Error('No such memory.'), { status: 404 });
      // Withdrawn by the person who shared it: only Restore (back to the queue, when they ask for it back) may touch it.
      if (e.status === 'withdrawn' && action !== 'restore') throw Object.assign(new Error('The person who shared this memory took it down, so it stays down.'), { status: 409 });
      switch (action) {
        case 'approve':
          db.prepare("UPDATE entries SET status = 'approved', approved_at = COALESCE(approved_at, ?), approved_by = COALESCE(approved_by, ?), updated_at = ? WHERE id = ?").run(t, actor, t, id);
          break;
        case 'hide':
          db.prepare("UPDATE entries SET status = 'hidden', featured = 0, updated_at = ? WHERE id = ?").run(t, id);
          break;
        case 'pending':
          db.prepare("UPDATE entries SET status = 'pending', updated_at = ? WHERE id = ?").run(t, id);
          break;
        case 'restore':
          if (e.status !== 'withdrawn') break;
          db.prepare("UPDATE entries SET status = 'pending', withdrawn_at = NULL, updated_at = ? WHERE id = ?").run(t, id);
          break;
        case 'feature': {
          const top = db.prepare('SELECT MAX(rank) AS r FROM entries WHERE featured = 1').get().r || 0;
          db.prepare('UPDATE entries SET featured = 1, rank = ?, updated_at = ? WHERE id = ?').run(top + 1, t, id);
          break;
        }
        case 'unfeature':
          db.prepare('UPDATE entries SET featured = 0, updated_at = ? WHERE id = ?').run(t, id);
          break;
        case 'approve-edit':
          if (e.pending_body == null) break;
          revise(id, actor, 'body', e.body, e.pending_body);
          db.prepare('UPDATE entries SET body = pending_body, pending_body = NULL, pending_at = NULL, updated_at = ? WHERE id = ?').run(t, id);
          break;
        case 'reject-edit':
          db.prepare('UPDATE entries SET pending_body = NULL, pending_at = NULL, updated_at = ? WHERE id = ?').run(t, id);
          break;
        default:
          throw bad('Unknown action.');
      }
      audit(actor, action, id, extra || null);
      return get(id, 'admin');
    });
  }

  // A moderator's edit. Consent can be narrowed (public -> family, in the book -> out), never widened.
  function moderatorEdit(id, fields, actor) {
    const t = now();
    return tx(db, () => {
      const e = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
      if (!e) throw Object.assign(new Error('No such memory.'), { status: 404 });
      const sets = [], args = [];
      const put = (col, val) => {
        if (String(e[col] == null ? '' : e[col]) === String(val == null ? '' : val)) return;
        sets.push(col + ' = ?'); args.push(val); revise(id, actor, col, e[col], val);
      };
      if ('body' in fields) put('body', clean(fields.body, LIMITS.body));
      if ('title' in fields) put('title', clean(fields.title, LIMITS.title) || null);
      if ('name' in fields) { const n = clean(fields.name, LIMITS.name); if (n) put('name', n); }
      if ('relationship' in fields && knownRel(fields.relationship)) put('relationship', fields.relationship);
      if ('chapter' in fields) put('chapter', PROMPT_KEYS.includes(fields.chapter) && fields.chapter !== e.prompt ? fields.chapter : null);
      if ('year' in fields) {
        const y = fields.year === '' || fields.year == null ? null : Number(fields.year);
        if (y != null && (!Number.isInteger(y) || y < 1900 || y > new Date(t).getFullYear())) throw bad('That year looks off.');
        put('year', y);
      }
      if ('place' in fields) put('place', clean(fields.place, LIMITS.place) || null);
      if ('event' in fields) put('event', clean(fields.event, LIMITS.event) || null);
      if ('link' in fields) { const l = cleanLink(fields.link); if (l === null) throw bad("That link doesn't look right."); put('link_url', l || null); }
      if ('note' in fields) put('note', clean(fields.note, LIMITS.note) || null);
      if ('visibility' in fields) {
        const v = fields.visibility === 'family' ? 'family' : 'public';
        if (v === 'public' && e.visibility === 'family') throw bad('Only the person who shared it can make a family-only memory public.');
        put('visibility', v);
      }
      if ('book' in fields) {
        const b = truthy(fields.book) ? 1 : 0;
        if (b && !e.book) throw bad("Only the person who shared it can put it in the book: they said it shouldn't be.");
        put('book', b);
      }
      if (!sets.length) return get(id, 'admin');
      sets.push('updated_at = ?'); args.push(t);
      db.prepare(`UPDATE entries SET ${sets.join(', ')} WHERE id = ?`).run(...args, id);
      audit(actor, 'edited', id, Object.keys(fields));
      return get(id, 'admin');
    });
  }

  // The moderation queue. tab: pending | approved | featured | hidden | withdrawn | family | edits | all
  function queue(opts) {
    opts = Object.assign({ tab: 'pending', limit: 50, offset: 0 }, opts);
    const where = [], args = [];
    switch (opts.tab) {
      case 'pending': where.push("e.status = 'pending'"); break;
      case 'approved': where.push("e.status = 'approved'"); break;
      case 'featured': where.push("e.featured = 1 AND e.status = 'approved'"); break;
      case 'hidden': where.push("e.status = 'hidden'"); break;
      case 'withdrawn': where.push("e.status = 'withdrawn'"); break;
      case 'family': where.push("e.visibility = 'family' AND e.status != 'withdrawn'"); break;
      case 'edits': where.push('e.pending_body IS NOT NULL'); break;
      default: where.push("e.status != 'withdrawn'");
    }
    if (opts.q) {
      const q = '%' + String(opts.q).trim().toLowerCase().replace(/[%_]/g, '') + '%';
      where.push('(lower(e.name) LIKE ? OR lower(e.body) LIKE ? OR lower(COALESCE(e.place, \'\')) LIKE ? OR e.id = ? OR lower(COALESCE(e.email, \'\')) LIKE ?)');
      args.push(q, q, q, String(opts.q).trim().toUpperCase(), q);
    }
    const order = opts.tab === 'pending' ? 'e.created_at ASC' : opts.tab === 'featured' ? 'e.rank' : 'e.created_at DESC';
    const rows = db.prepare(`SELECT e.* FROM entries e WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, Math.min(200, opts.limit) + 1, opts.offset | 0);
    const more = rows.length > opts.limit;
    return { entries: withMedia(rows.slice(0, opts.limit), 'admin'), more };
  }

  function tabCounts() {
    const r = db.prepare(`SELECT
      SUM(status = 'pending') AS pending, SUM(status = 'approved') AS approved, SUM(featured = 1 AND status = 'approved') AS featured,
      SUM(status = 'hidden') AS hidden, SUM(status = 'withdrawn') AS withdrawn,
      SUM(visibility = 'family' AND status != 'withdrawn') AS family, SUM(pending_body IS NOT NULL) AS edits,
      SUM(status != 'withdrawn') AS "all"
      FROM entries`).get();
    const requests = db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'open'").get().n;
    const out = { requests };
    for (const k of Object.keys(r)) out[k] = r[k] || 0;
    return out;
  }

  return {
    chapters, chapterTitle, chapterOrder, list, count, totals, get, lookup, byManageToken, bookEntries, setBookPositions, archiveEntries,
    create, contributorUpdate, withdraw, rotateManageToken, byEmail, moderate, moderatorEdit, queue, tabCounts,
    mediaFor, audit, revise, publicShape, scopeWhere, mediaWhere, PROMPTS
  };
};

Object.assign(module.exports, { scopeWhere, mediaWhere, publicShape, cleanEmail, cleanLink, truthy, LIMITS });
