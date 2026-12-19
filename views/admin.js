/* The moderators' pages. Mobile first: people will moderate from their phones. */
'use strict';

const { html, raw, paragraphs, jsonScript } = require('../lib/html');
const { LOCALE } = require('../lib/locale');
const { PRONOUNS } = require('../lib/words');
const layout = require('./layout');
const P = require('./parts');
const G = require('../lib/glasses');
const { TRIMS, ORDERS } = require('../lib/book');
const { TONES } = require('../lib/cover');

const TABS = [
  ['pending', 'To read'], ['edits', 'Edits'], ['requests', 'Requests'], ['approved', 'Up'], ['featured', 'Featured'],
  ['family', 'Family only'], ['hidden', 'Hidden'], ['withdrawn', 'Taken down'], ['all', 'All']
];

function adminPage(ctx, o) {
  const nav = [['/admin', 'Queue'], ['/admin/add', 'Add a memory'], ['/admin/exports', 'Book & exports'], ['/admin/settings', 'Settings'], ['/admin/people', 'People'], ['/admin/health', 'Health'], ['/admin/audit', 'Log']];
  const body = html`<div class="admin">
  <nav class="admin-nav" aria-label="Moderation">
    ${nav.map(([href, label]) => html`<a href="${href}"${ctx.path === href ? raw(' aria-current="page"') : ''}>${label}</a>`)}
    <form method="post" action="/auth/logout" class="admin-nav__out"><button type="submit" class="linkish">Sign out</button></form>
  </nav>
  ${o.body}
</div>`;
  return layout(ctx, { title: o.title, body, admin: true, noindex: true, bodyClass: 'page-admin', scripts: ['/js/admin.js'].concat(o.scripts || []) });
}

/* ---------- sign-in ---------- */

function login(ctx, d) {
  const body = html`<section class="wrap wrap--narrow gate">
  <p class="hero__kicker">Moderators</p>
  <h1>Sign in</h1>
  <p>We'll email you a sign-in link and a 6-digit code. Only people the site owner has invited can sign in.</p>
  <form method="post" action="/auth/start" class="stack">
    <input type="hidden" name="next" value="${d.next || ''}">
    <label class="field"><span class="field__label">Your email</span><input name="email" type="email" value="${d.email || ''}" required autocomplete="email" inputmode="email" autofocus></label>
    ${d.error ? html`<p class="form-error" role="alert">${d.error}</p>` : ''}
    <button class="btn" type="submit">Email me a sign-in link</button>
  </form>
</section>`;
  return layout(ctx, { title: 'Sign in', body, noindex: true });
}

function code(ctx, d) {
  const body = html`<section class="wrap wrap--narrow gate">
  <h1>Check your email</h1>
  <p>If <strong>${d.email}</strong> is a moderator's address, a sign-in email is on its way. Tap the link in it, or type the 6-digit code here.</p>
  <form method="post" action="/auth/code" class="stack">
    <input type="hidden" name="email" value="${d.email}"><input type="hidden" name="next" value="${d.next || ''}">
    <label class="field"><span class="field__label">Code</span><input name="code" inputmode="numeric" pattern="[0-9 ]*" autocomplete="one-time-code" maxlength="7" required autofocus class="code-input"></label>
    ${d.error ? html`<p class="form-error" role="alert">${d.error}</p>` : ''}
    <button class="btn" type="submit">Sign in</button>
  </form>
  <p class="muted">No email after a few minutes? Check spam, or <a href="/admin/login?email=${encodeURIComponent(d.email || '')}">try again</a>.</p>
</section>`;
  return layout(ctx, { title: 'Check your email', body, noindex: true });
}

// The link in the email lands here; a button press signs in (mail scanners follow links, but don't press buttons).
function confirm(ctx, d) {
  const body = html`<section class="wrap wrap--narrow gate">
  <h1>Sign in as ${d.email}?</h1>
  <form method="post" action="/auth/verify"><input type="hidden" name="t" value="${d.token}"><button class="btn btn--big" type="submit" autofocus>Sign in</button></form>
</section>`;
  return layout(ctx, { title: 'Sign in', body, noindex: true });
}

/* ---------- the queue ---------- */

function consentLine(e) {
  return html`<ul class="consent">
    <li class="${e.visibility === 'family' ? 'is-family' : ''}">${e.visibility === 'family' ? '🔒 Family only' : '🌐 Everyone'}</li>
    <li>${e.book ? '📖 Book: yes' : '📖 Book: no'}</li>
    ${e.media.length ? html`<li>${e.consent_rights ? '✓ Has rights to the photos' : '⚠ Rights not confirmed'}</li>` : ''}
    ${e.email ? html`<li>✉ Left an email</li>` : ''}
    ${e.on_behalf_of ? html`<li>Added by ${e.on_behalf_of}</li>` : ''}
  </ul>`;
}

function thumbs(e) {
  if (!e.media.length) return '';
  return html`<div class="thumbs">${e.media.map(m => html`<a class="thumb${m.hidden ? ' is-hidden' : ''}" href="/admin/e/${e.id}#media-${m.id}" title="${m.kind}${m.hidden ? ' (hidden)' : ''}">
    ${m.status === 'ready' && m.kind === 'photo' ? html`<img src="${P.mediaUrl(m, '480.jpg')}" alt="" loading="lazy">`
      : m.status === 'ready' && m.kind === 'video' ? html`<img src="${P.mediaUrl(m, 'poster-480.jpg')}" alt="" loading="lazy"><span class="thumb__badge">▶ ${P.duration(m.duration)}</span>`
      : html`<span class="thumb__icon">${m.kind === 'audio' ? '🎙' : m.kind === 'video' ? '▶' : '📷'}<small>${m.status === 'ready' ? (m.kind === 'audio' ? P.duration(m.duration) : '') : m.status === 'failed' ? 'failed' : '…'}</small></span>`}
  </a>`)}</div>`;
}

function queueCard(ctx, e, chapters, tab) {
  const ex = P.clip(e.body, 1200);
  return html`<article class="qcard qcard--${e.status}" data-qcard="${e.id}" tabindex="-1">
  <header class="qcard__head">
    <label class="qcard__pick"><input type="checkbox" data-pick="${e.id}"><span class="sr">Select</span></label>
    <div>
      <p class="qcard__who"><strong>${e.name}</strong> · ${ctx.settings.relationship(e.relationship).label}</p>
      <p class="qcard__meta">${ctx.settings.prompt(e.prompt).label} · ${P.fmtDateTime(e.created_at)} · <a href="/admin/e/${e.id}">${e.id}</a>
        ${e.status !== 'pending' ? html` · <span class="pill pill--${e.status === 'approved' ? 'ok' : 'warn'}">${e.status}</span>` : ''}
        ${e.featured ? html` <span class="pill pill--ok">★ featured</span>` : ''}
        ${e.flag ? html` <span class="pill pill--warn" title="Spam check">⚑ ${e.flag}</span>` : ''}</p>
    </div>
  </header>
  ${e.title ? html`<h3 class="qcard__title">${e.title}</h3>` : ''}
  ${tab === 'edits' && e.pending_body != null ? html`<div class="edit-compare">
      <div><p class="edit-compare__label">Up now</p><div class="qcard__text">${paragraphs(e.body)}</div></div>
      <div><p class="edit-compare__label">Their edit</p><div class="qcard__text">${paragraphs(e.pending_body)}</div></div></div>`
    : html`<div class="qcard__text">${paragraphs(ex.text)}${ex.cut ? html` <a href="/admin/e/${e.id}">Read it all</a>` : ''}</div>`}
  ${e.link_url ? html`<p class="qcard__link">🔗 <a href="${e.link_url}" rel="noopener nofollow" target="_blank">${e.link_url}</a></p>` : ''}
  ${[e.year, e.place, e.event].some(Boolean) ? html`<p class="muted">${[e.year, e.place, e.event].filter(Boolean).join(' · ')}</p>` : ''}
  ${thumbs(e)}
  ${consentLine(e)}
  ${e.note ? html`<p class="qcard__note">Note: ${e.note}</p>` : ''}
  <div class="qcard__actions">
    ${tab === 'edits' && e.pending_body != null ? html`
      <button class="btn btn--small" data-act="approve-edit">Use their edit</button>
      <button class="btn btn--small btn--ghost-dark" data-act="reject-edit">Keep what's up</button>` : html`
    ${e.status !== 'approved' && e.status !== 'withdrawn' ? html`<button class="btn btn--small btn--ok" data-act="approve" title="a">Approve</button>` : ''}
    ${e.status !== 'hidden' && e.status !== 'withdrawn' ? html`<button class="btn btn--small btn--ghost-dark" data-act="hide" title="h">Hide</button>` : ''}
    ${e.status === 'hidden' ? html`<button class="btn btn--small btn--ghost-dark" data-act="pending">Back to the queue</button>` : ''}
    ${e.status === 'withdrawn' ? html`<button class="btn btn--small btn--ghost-dark" data-act="restore">Restore</button>` : ''}
    ${e.status === 'approved' ? html`<button class="btn btn--small btn--ghost-dark" data-act="${e.featured ? 'unfeature' : 'feature'}" title="f">${e.featured ? 'Unfeature' : '★ Feature'}</button>` : ''}`}
    <label class="qcard__chapter"><span class="sr">Chapter</span><select data-chapter>
      ${chapters.map(c => html`<option value="${c.key}"${(e.chapter || e.prompt) === c.key ? raw(' selected') : ''}>${c.title}</option>`)}</select></label>
    <a class="btn btn--small btn--ghost-dark" href="/admin/e/${e.id}">Edit</a>
  </div>
  <p class="qcard__status" data-qstatus role="status"></p>
</article>`;
}

function tabsBar(counts, tab) {
  return html`<div class="tabs" role="tablist">${TABS.map(([k, label]) => html`<a role="tab" class="tab${tab === k ? ' tab--on' : ''}" href="/admin?tab=${k}"${tab === k ? raw(' aria-selected="true"') : ''}>${label}${counts[k] ? html` <span class="tab__n">${counts[k]}</span>` : ''}</a>`)}</div>`;
}

// The site's own words and pictures come from Settings: until the basics are in, the queue lists what's left.
function setupList(ctx) {
  const s = ctx.settings;
  const items = [
    { done: !!s.get('portrait_media'), text: 'Add a portrait', href: '/admin/settings#person' },
    { done: !!s.get('about_md'), text: 'Write the About page', href: '/admin/settings#pages' },
    { done: !!s.get('family_passcode_hash'), text: 'Set a passcode for the family room', href: '/admin/settings#sharing' },
    { done: !!s.get('service_md'), text: 'Add the details of the service or celebration of life, if there is one', href: '/admin/settings#pages', later: true },
    { done: !!s.get('deadline'), text: 'Choose when the book gets put together', href: '/admin/settings#sharing', later: true }
  ];
  if (items.every(i => i.done || i.later)) return '';
  return html`<aside class="setup" aria-label="Getting the site ready">
  <h2>Getting the site ready <span class="setup__count">${items.filter(i => i.done).length} of ${items.length} done</span></h2>
  <ul>${items.map(i => html`<li class="${i.done ? 'is-done' : ''}">${i.done ? html`<span class="setup__mark" aria-hidden="true">✓</span> ${i.text}<span class="sr"> (done)</span>` : html`<span class="setup__mark" aria-hidden="true"></span> <a href="${i.href}">${i.text}</a>`}</li>`)}</ul>
</aside>`;
}

function queue(ctx, d) {
  const body = html`<section class="wrap queue">
  ${setupList(ctx)}
  ${tabsBar(d.counts, d.tab)}
  <form class="queue__search" method="get" action="/admin"><input type="hidden" name="tab" value="${d.tab}">
    <label><span class="sr">Search</span><input type="search" name="q" value="${d.q}" placeholder="Search names, words, places, codes, emails"></label><button class="btn btn--small" type="submit">Search</button></form>
  ${d.tab === 'pending' && d.list.entries.length > 1 ? html`<p class="queue__bulk"><button class="btn btn--small btn--ghost-dark" type="button" data-pick-all>Select all</button>
    <button class="btn btn--small btn--ok" type="button" data-bulk="approve">Approve selected</button>
    <span class="muted queue__keys">Keys: j / k to move, a approve, h hide, f feature, e edit</span></p>` : ''}
  ${d.list.entries.length ? html`<div class="queue__list" data-queue>${d.list.entries.map(e => queueCard(ctx, e, d.chapters, d.tab))}</div>`
    : html`<div class="empty"><p>${d.tab === 'pending' ? 'Nothing waiting. 🎉' : 'Nothing here.'}</p></div>`}
  ${d.list.more || d.offset ? html`<p class="pager">${d.offset ? html`<a href="/admin?tab=${d.tab}&q=${encodeURIComponent(d.q)}&offset=${Math.max(0, d.offset - 50)}">← Newer</a>` : ''}
    ${d.list.more ? html`<a href="/admin?tab=${d.tab}&q=${encodeURIComponent(d.q)}&offset=${d.offset + 50}">More →</a>` : ''}</p>` : ''}
</section>`;
  return adminPage(ctx, { title: 'Moderate', body });
}

function requests(ctx, d) {
  const body = html`<section class="wrap queue">
  ${tabsBar(d.counts, 'requests')}
  <p class="muted">"Request a change" notes from the public: a wrong name, a photo someone is in, something that should come down.</p>
  ${d.requests.length ? html`<div class="queue__list">${d.requests.map(r => html`<article class="qcard${r.status === 'done' ? ' qcard--done' : ''}">
    <p class="qcard__meta">${P.fmtDateTime(r.created_at)}${r.entry_id ? html` · about <a href="/admin/e/${r.entry_id}">${r.entry_id}</a>` : ''}${r.status === 'done' ? html` · <span class="pill pill--ok">done by ${r.handled_by}</span>` : ''}</p>
    <div class="qcard__text">${paragraphs(r.message)}</div>
    ${r.contact ? html`<p>Contact: ${r.contact}</p>` : ''}
    ${r.status === 'open' ? html`<p><button class="btn btn--small" data-request-done="${r.id}">Mark done</button></p>` : ''}
  </article>`)}</div>` : html`<div class="empty"><p>No requests.</p></div>`}
</section>`;
  return adminPage(ctx, { title: 'Requests', body });
}

/* ---------- the editor ---------- */

function editor(ctx, d) {
  const e = d.e;
  const field = (name, label, value, attrs) => html`<label class="field"><span class="field__label">${label}</span><input name="${name}" value="${value == null ? '' : value}"${raw(attrs || '')}></label>`;
  const body = html`<section class="wrap editor" data-editor="${e.id}">
  <p class="editor__back"><a href="/admin">← Queue</a> · Memory <strong>${e.id}</strong> · <span class="pill pill--${e.status === 'approved' ? 'ok' : 'warn'}">${e.status}</span>
    ${e.status === 'approved' ? html` · <a href="/m/${e.id}">See it on the site</a>` : ''}</p>
  <div class="editor__grid">
    <form class="stack editor__form" data-edit-form>
      <h1 class="editor__title">${e.name}</h1>
      <p class="muted">${ctx.settings.relationship(e.relationship).label} · ${ctx.settings.prompt(e.prompt).label} · shared ${P.fmtDateTime(e.created_at)}${e.email ? html` · ${e.email}` : ''}</p>
      ${field('name', 'Name', e.name, ' maxlength="80" required')}
      <label class="field"><span class="field__label">How they knew ${ctx.settings.words().them}</span><select name="relationship">${ctx.settings.knownRelationships().filter(r => !r.retired || r.key === e.relationship).map(r => html`<option value="${r.key}"${e.relationship === r.key ? raw(' selected') : ''}>${r.label}</option>`)}</select></label>
      <label class="field"><span class="field__label">Chapter</span><select name="chapter">${d.chapters.map(c => html`<option value="${c.key}"${(e.chapter || e.prompt) === c.key ? raw(' selected') : ''}>${c.title}</option>`)}</select></label>
      ${field('title', 'Title (optional, shown above the memory)', e.title, ' maxlength="120"')}
      <label class="field"><span class="field__label">The memory</span><span class="field__hint">Fix typos and trim if needed. The original wording is always kept for the family's archive.</span>
        <textarea name="body" rows="14" maxlength="20000" data-autogrow>${e.body}</textarea></label>
      ${e.pending_body != null ? html`<div class="notice"><p><strong>They sent an edit:</strong></p><div class="qcard__text">${paragraphs(e.pending_body)}</div>
        <p><button type="button" class="btn btn--small" data-act="approve-edit">Use their edit</button> <button type="button" class="btn btn--small btn--ghost-dark" data-act="reject-edit">Keep what's up</button></p></div>` : ''}
      <div class="row">${field('year', 'Year', e.year, ' inputmode="numeric" maxlength="4"')}${field('place', 'Place', e.place, ' maxlength="120"')}</div>
      ${field('event', 'Occasion', e.event, ' maxlength="120"')}
      ${field('link', 'Link', e.link_url, ' type="url" maxlength="500"')}
      <fieldset class="field"><legend class="field__label">Who can see it</legend>
        <label class="check"><input type="radio" name="visibility" value="public"${e.visibility === 'public' ? raw(' checked') : raw(' disabled')}> Everyone</label>
        <label class="check"><input type="radio" name="visibility" value="family"${e.visibility === 'family' ? raw(' checked') : ''}> Family only</label>
        <label class="check"><input type="checkbox" name="book" value="1"${e.book ? raw(' checked') : raw(' disabled')}> In the book</label>
        <p class="field__hint">You can make it more private, never less: only the person who shared it can widen it.</p></fieldset>
      <label class="field"><span class="field__label">Moderators' note (private)</span><textarea name="note" rows="2" maxlength="1000">${e.note || ''}</textarea></label>
      <p class="form-error" data-form-error role="alert" hidden></p>
      <p class="editor__save"><button class="btn" type="submit">Save</button> <span class="form-note" data-edit-note role="status"></span></p>
      <div class="qcard__actions" data-qcard="${e.id}">
        ${e.status !== 'approved' && e.status !== 'withdrawn' ? html`<button type="button" class="btn btn--small btn--ok" data-act="approve">Approve</button>` : ''}
        ${e.status !== 'hidden' && e.status !== 'withdrawn' ? html`<button type="button" class="btn btn--small btn--ghost-dark" data-act="hide">Hide</button>` : ''}
        ${e.status === 'hidden' ? html`<button type="button" class="btn btn--small btn--ghost-dark" data-act="pending">Back to the queue</button>` : ''}
        ${e.status === 'withdrawn' ? html`<button type="button" class="btn btn--small btn--ghost-dark" data-act="restore">Restore</button>` : ''}
        ${e.status === 'approved' ? html`<button type="button" class="btn btn--small btn--ghost-dark" data-act="${e.featured ? 'unfeature' : 'feature'}">${e.featured ? 'Unfeature' : '★ Feature'}</button>` : ''}
        <p class="qcard__status" data-qstatus role="status"></p>
      </div>
    </form>

    <div class="editor__side">
      <h2 class="section-title">Photos, videos and voices</h2>
      ${e.media.length ? html`<ol class="media-list" data-media-list data-entry="${e.id}">${e.media.map(m => html`<li class="media-item${m.hidden ? ' is-hidden' : ''}" id="media-${m.id}" data-media="${m.id}">
        <div class="media-item__preview">
          ${m.status !== 'ready' ? html`<div class="media-pending">${m.status === 'failed' ? html`Couldn't process: ${m.error || 'unknown error'} <button type="button" class="linkish" data-media-retry>Try again</button>` : 'Being prepared…'}</div>`
            : m.kind === 'photo' ? html`<img src="${P.mediaUrl(m, '960.jpg')}" alt="" loading="lazy">${m.low_dpi ? html`<span class="pill pill--warn">small for print</span>` : ''}`
            : m.kind === 'video' ? html`<video controls preload="none" poster="${P.poster(m, 480)}" src="${P.mediaUrl(m, 'web.mp4')}"></video>`
            : html`<audio controls preload="none" src="${P.mediaUrl(m, 'audio.m4a')}"></audio>`}
        </div>
        <p class="muted media-item__meta">${m.kind} · ${Math.round((m.size || 0) / 1048576 * 10) / 10} MB${m.w ? ` · ${m.w}×${m.h}` : ''}${m.duration ? ` · ${P.duration(m.duration)}` : ''} · <a href="/media/${m.id}/original">original</a>${m.original_name ? html` <span title="Original file name (private)">(${m.original_name})</span>` : ''}</p>
        <label class="field"><span class="field__label">Caption</span><input data-media-field="caption" value="${m.caption || ''}" maxlength="1000"></label>
        ${m.kind === 'photo' ? html`<label class="field"><span class="field__label">Describe it (for people who can't see it)</span><input data-media-field="alt" value="${m.alt || ''}" maxlength="1000"></label>` : ''}
        ${m.kind !== 'photo' ? html`<label class="field"><span class="field__label">Transcript</span><textarea data-media-field="transcript" rows="3" maxlength="20000">${m.transcript || ''}</textarea></label>` : ''}
        <p class="media-item__actions">
          ${m.kind === 'photo' ? html`<button type="button" class="btn btn--small btn--ghost-dark" data-media-rotate="${(m.rotate || 0) + 90}">↻ Rotate</button>` : ''}
          <button type="button" class="btn btn--small btn--ghost-dark" data-media-up>↑</button>
          <button type="button" class="btn btn--small btn--ghost-dark" data-media-hide="${m.hidden ? 0 : 1}">${m.hidden ? 'Show' : 'Hide'}</button>
          <button type="button" class="btn btn--small btn--danger" data-media-delete>Delete</button>
          <span class="form-note" data-media-note role="status"></span></p>
      </li>`)}</ol>` : html`<p class="muted">None.</p>`}

      ${d.requests.length ? html`<h2 class="section-title">Change requests</h2>${d.requests.map(r => html`<div class="notice"><p class="muted">${P.fmtDateTime(r.created_at)} · ${r.status}</p>${paragraphs(r.message)}${r.contact ? html`<p>Contact: ${r.contact}</p>` : ''}</div>`)}` : ''}

      <details class="history"><summary>Original wording</summary><div class="qcard__text">${paragraphs(e.body_original)}</div></details>
      <details class="history"><summary>Changes (${d.revisions.length})</summary>
        <ol class="log">${d.revisions.map(r => html`<li><span class="muted">${P.fmtDateTime(r.at)} · ${r.actor} · ${r.field}</span><br><del>${P.excerpt(r.before, 200).text}</del> → <ins>${P.excerpt(r.after, 200).text}</ins></li>`)}</ol></details>
      <details class="history"><summary>Log (${d.log.length})</summary>
        <ol class="log">${d.log.map(a => html`<li><span class="muted">${P.fmtDateTime(a.at)}</span> ${a.actor}: ${a.action}</li>`)}</ol></details>
    </div>
  </div>
</section>`;
  return adminPage(ctx, { title: `Edit ${e.id}`, body });
}

/* ---------- people ---------- */

function people(ctx, d) {
  const owner = d.me.role === 'owner';
  const body = html`<section class="wrap wrap--narrow">
  <h1>People</h1>
  <h2 class="section-title">Moderators</h2>
  <ul class="people">${d.members.map(m => html`<li><strong>${m.name || m.email}</strong> ${m.name ? html`<span class="muted">${m.email}</span>` : ''} <span class="pill${m.role === 'owner' ? ' pill--ok' : ''}">${m.role}</span>
    ${m.last_login_at ? html`<span class="muted"> · last in ${P.fmtDate(m.last_login_at)}</span>` : ''}
    ${owner && !m.envOwner && m.email !== d.me.email ? html` <button type="button" class="linkish" data-remove-mod="${m.email}">Remove</button>` : ''}</li>`)}</ul>
  ${owner ? html`<form class="stack card-form" data-invite>
    <h3>Invite a moderator</h3>
    <label class="field"><span class="field__label">Their email</span><input name="email" type="email" required></label>
    <label class="field"><span class="field__label">Their name</span><input name="name" maxlength="80"></label>
    <label class="field"><span class="field__label">Role</span><select name="role"><option value="moderator">Moderator: reads, approves, edits</option><option value="owner">Owner: also people, backups, originals</option></select></label>
    <button class="btn" type="submit">Send the invite</button><p class="form-note" role="status" data-note></p>
  </form>` : ''}

  <h2 class="section-title">Your alerts</h2>
  <form class="stack card-form" data-me>
    <label class="field"><span class="field__label">Your name (shown to other moderators)</span><input name="name" value="${d.me.name || ''}" maxlength="80"></label>
    <fieldset class="field"><legend class="field__label">Email me about new memories</legend>
      ${[['immediate', 'As each one arrives'], ['digest', 'One email an hour at most'], ['daily', 'Once a day'], ['off', 'Never']].map(([v, l]) => html`<label class="check"><input type="radio" name="alerts" value="${v}"${(d.me.alerts || 'digest') === v ? raw(' checked') : ''}> ${l}</label>`)}
    </fieldset>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  ${owner ? html`<h2 class="section-title">Backup tokens</h2>
  <p>A token lets <code>scripts/backup-pull.ps1</code> copy every original and the database to your own computer, and lets <code>scripts/make-book.js</code> make the book PDF. Treat it like a password.</p>
  <ul class="people">${d.tokens.map(t => html`<li><strong>${t.label}</strong> <span class="muted">made ${P.fmtDate(t.created_at)} by ${t.created_by}${t.last_used_at ? ` · last used ${P.fmtDate(t.last_used_at)}` : ' · never used'}</span> <button type="button" class="linkish" data-revoke="${t.id}">Revoke</button></li>`)}</ul>
  <form class="stack card-form" data-token>
    <label class="field"><span class="field__label">What's it for?</span><input name="label" value="Backup on my computer" maxlength="80"></label>
    <button class="btn" type="submit">Make a token</button>
    <div data-token-out hidden><p><strong>Copy it now. It won't be shown again.</strong></p><p class="copy"><input readonly data-token-value aria-label="Backup token"><button type="button" class="btn btn--small" data-copy>Copy</button></p></div>
  </form>` : ''}
</section>`;
  return adminPage(ctx, { title: 'People', body });
}

/* ---------- settings ---------- */

// The fields /admin/setup and Settings both ask for.
function portraitSet(d, w) {
  return html`<div class="portrait-set">
      <div class="portrait-set__img">${d.portrait ? html`<img src="${P.mediaUrl(d.portrait, '480.jpg')}" alt="Current portrait">` : html`<span class="muted">No portrait yet. The home page shows ${w.their} name on its own.</span>`}</div>
      <div><label class="btn btn--small" for="portrait-file">${d.portrait ? 'Change the portrait' : 'Choose a portrait'}</label><input type="file" id="portrait-file" accept="image/*,.heic" class="sr" data-portrait-file>
        <p class="field__hint">Shown whole in a simple frame, never cropped, so a memorial card with a name and dates printed on it works well.</p>
        <p class="form-note" data-portrait-note role="status"></p></div>
    </div>`;
}

function personFields(s) {
  const text = (k, label, hint, attrs) => html`<label class="field"><span class="field__label">${label}</span>${hint ? html`<span class="field__hint">${hint}</span>` : ''}<input name="${k}" value="${s[k] || ''}"${raw(attrs || '')}></label>`;
  const date = (k, label) => html`<label class="field"><span class="field__label">${label}</span><input type="date" name="${k}" value="${/^\d{4}-\d{2}-\d{2}$/.test(s[k] || '') ? s[k] : ''}"></label>`;
  return html`${text('display_name', 'The name people knew', 'Shown large on the home page and the book.', ' maxlength="80" required')}
    <div class="row">${text('full_name', 'Full name', 'Only if it’s different.', ' maxlength="120"')}${text('short_name', 'What to call them in a sentence', 'Empty uses the first word of the name.', ' maxlength="40"')}</div>
    <fieldset class="field"><legend class="field__label">Pronouns</legend>
      ${Object.entries(PRONOUNS).map(([k, p]) => html`<label class="check"><input type="radio" name="pronouns" value="${k}"${s.pronouns === k ? raw(' checked') : ''}> ${p.label}</label>`)}</fieldset>
    <div class="row">${date('born', 'Born')}${date('died', 'Died')}</div>`;
}

// The first visit to /admin. Everything here can be changed later in Settings.
function setup(ctx, d) {
  const w = ctx.settings.words();
  const body = html`<section class="wrap wrap--narrow settings message">
  <p class="hero__kicker">Welcome</p>
  <h1>Who is this for?</h1>
  <p>A name is all it needs. The rest can wait, and everything can be changed later in Settings. Visitors see a short “being set up” page until you press the button.</p>
  <form class="stack card-form" data-settings-form data-next="/admin">
    <input type="hidden" name="setup_done" value="1">
    ${personFields(d.s)}
    ${portraitSet(d, w)}
    <button class="btn btn--big" type="submit">Open the site</button><p class="form-note" role="status" data-note></p>
  </form>
</section>`;
  return layout(ctx, { title: 'Set up', body, admin: true, noindex: true, bare: true, bodyClass: 'page-admin', scripts: ['/js/uploader.js', '/js/admin.js'] });
}

// "Raise a glass" is off until someone chooses it here: one button, and what it does in plain words.
function glassSection(s, w, n, see) {
  const on = !!s.glass_enabled;
  const first = w.first;
  const people = `${n.toLocaleString(LOCALE)} ${n === 1 ? 'person has' : 'people have'}`;
  return html`<form class="stack card-form" data-settings-form data-reload id="glass">
    <h2>Raise a glass ${see('/')}</h2>
    <p>This puts a button on the home page, under the count of memories: <strong>“Raise a glass to ${first}”</strong>. A visitor taps it once to toast ${w.them}, and it then asks whether they have a story to share. It’s anonymous and counts once per visitor.</p>
    <p>The total stays hidden until ${G.SHOW_FROM} people have raised a glass. Once there are that many, the last page of the book says so too.</p>
    <p class="muted">It starts off. Turn it on if a toast feels right for ${w.them} and ${w.their} family. If ${w.they} didn’t drink, or it would feel wrong, leave it off.</p>
    <p class="glass-state"><strong>${on ? 'On.' : 'Off.'}</strong> ${on ? `${people} raised a glass so far.` : 'The home page doesn’t show it.'}${!on && n ? ` ${people} raised one while it was on; that total is kept.` : ''}</p>
    <input type="hidden" name="glass_enabled" value="${on ? '0' : '1'}">
    <button class="btn${on ? ' btn--ghost-dark' : ''}" type="submit">${on ? 'Turn it off' : 'Turn on “Raise a glass”'}</button><p class="form-note" role="status" data-note></p>
  </form>`;
}

function settings(ctx, d) {
  const s = d.s;
  const w = ctx.settings.words();
  const owner = d.me.role === 'owner';
  const text = (k, label, hint, attrs) => html`<label class="field"><span class="field__label">${label}</span>${hint ? html`<span class="field__hint">${hint}</span>` : ''}<input name="${k}" value="${s[k] == null ? '' : s[k]}"${raw(attrs || '')}></label>`;
  const area = (k, label, hint, rows) => html`<label class="field"><span class="field__label">${label}</span>${hint ? html`<span class="field__hint">${hint}</span>` : ''}<textarea name="${k}" rows="${rows || 6}" data-autogrow>${s[k] || ''}</textarea></label>`;
  const see = (href, label) => html`<a class="see-it" href="${href}" target="_blank" rel="noopener">${label || 'See it'} ↗</a>`;
  const date = (k, label, hint) => html`<label class="field"><span class="field__label">${label}</span>${hint ? html`<span class="field__hint">${hint}</span>` : ''}<input type="date" name="${k}" value="${/^\d{4}-\d{2}-\d{2}$/.test(s[k] || '') ? s[k] : ''}"></label>`;
  const body = html`<section class="wrap wrap--narrow settings" data-settings>
  <h1>Settings</h1>
  <p class="muted">Everything visitors read is set here. Each section saves on its own, and changes show on the site straight away. Longer text takes simple formatting: **bold**, *italic*, [a link](https://…), "## Heading", and "- " for lists.</p>
  <nav class="jump" aria-label="Settings sections"><a href="#person">${w.first}</a><a href="#pages">Pages</a><a href="#timeline">Timeline</a><a href="#elsewhere">Links</a><a href="#questions">Share form</a><a href="#sharing">Sharing &amp; family</a><a href="#glass">Raise a glass</a><a href="#chapters">Chapters</a><a href="#book">Book</a>${owner ? html`<a href="#limits">Limits</a>` : ''}</nav>

  <form class="stack card-form" data-settings-form id="person">
    <h2>${w.name} ${see('/')}</h2>
    ${portraitSet(d, w)}
    ${personFields(s)}
    ${text('hometown', 'Hometown')}
    ${text('site_name', 'Name of the site', 'Shown in browser tabs and when a link to the site is shared.')}
    ${text('tagline', 'One line about ' + w.them, 'Shown under the name on the home page and the About page. Leave empty to leave it out.')}
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form id="pages">
    <h2>Pages</h2>
    ${area('intro', html`Welcome text ${see('/', 'Home page')}`, '', 4)}
    ${area('about_md', html`About page ${see('/about')}`, `Who ${w.they} ${w.was}, in your own words.`, 14)}
    ${area('service_md', html`Celebration of life or service details ${see('/about')}`, 'Shown on the About page. Leave empty to hide.', 4)}
    <div class="row">${text('fund_label', 'Donation button text', `Like "Give to the food bank in ${w.their} name"`)}${text('fund_url', 'Donation link')}</div>
    ${area('share_intro', html`Top of the share page ${see('/share')}`, '', 3)}
    ${text('notes_title', html`Name of the advice page ${see('/notes')}`, 'A page of its own for the advice people share. Leave empty to take it out of the menu.', ' maxlength="80"')}
    ${area('notes_intro', 'Top of the advice page', '', 3)}
    ${area('site_about', 'About this site', 'The first lines at the bottom of every page: who made this and why.', 3)}
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form data-list="timeline" id="timeline">
    <h2>Timeline on the About page ${see('/about')}</h2>
    <ol class="rows" data-rows>${(s.timeline || []).map(t => html`<li class="row row--item"><input data-k="year" value="${t.year}" placeholder="Year" class="row__small"><input data-k="text" value="${t.text}" placeholder="What happened"><button type="button" class="linkish" data-row-del>Remove</button></li>`)}</ol>
    <p><button type="button" class="btn btn--small btn--ghost-dark" data-row-add='["year","text"]'>Add a line</button></p>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form data-list="elsewhere" id="elsewhere">
    <h2>${w.first} elsewhere</h2>
    <p class="field__hint">Podcasts, clips and tributes on other sites: listed on the About page and in "Links to save".</p>
    <ol class="rows" data-rows>${(s.elsewhere || []).map(l => html`<li class="row row--item"><input data-k="title" value="${l.title}" placeholder="Title"><input data-k="by" value="${l.by || ''}" placeholder="By" class="row__small"><input data-k="url" value="${l.url}" placeholder="https://"><button type="button" class="linkish" data-row-del>Remove</button></li>`)}</ol>
    <p><button type="button" class="btn btn--small btn--ghost-dark" data-row-add='["title","by","url"]'>Add a link</button></p>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form data-list="relationships" data-reload id="questions">
    <h2>How people knew ${w.them} ${see('/share')}</h2>
    <p class="field__hint">The choices on the share form. The second box is what goes after a name, as in “Sam, friend”. “Other” is always there.</p>
    <ol class="rows" data-rows>${ctx.settings.relationships().filter(r => r.key !== 'other').map(r => html`<li class="row row--item"><input type="hidden" data-k="key" value="${r.key}"><input data-k="label" value="${r.label}" placeholder="Choice" aria-label="Choice" maxlength="60"><input data-k="short" value="${r.short}" placeholder="After a name" aria-label="After a name" maxlength="60"><button type="button" class="linkish" data-row-del>Remove</button></li>`)}</ol>
    <p><button type="button" class="btn btn--small btn--ghost-dark" data-row-add='["label","short"]'>Add a choice</button></p>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form id="places">
    <h2>Places to suggest</h2>
    <label class="field"><span class="field__label">One on each line</span><span class="field__hint">Offered as people type in “Where was it?” on the share form. They can always type something else.</span><textarea name="places" rows="4" data-autogrow>${(s.places || []).join('\n')}</textarea></label>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form id="sharing">
    <h2>Sharing and the family room</h2>
    ${date('deadline', 'Sharing for the book closes on', 'Leave empty until you know. The home and share pages show the date.')}
    <fieldset class="field"><legend class="field__label">After that date</legend>
      <label class="check"><input type="radio" name="after_deadline" value="late"${s.after_deadline !== 'closed' ? raw(' checked') : ''}> Keep taking memories (they may miss the book)</label>
      <label class="check"><input type="radio" name="after_deadline" value="closed"${s.after_deadline === 'closed' ? raw(' checked') : ''}> Close sharing</label></fieldset>
    <label class="field"><span class="field__label">Family room passcode</span><span class="field__hint">${s.family_passcode_hash ? 'A passcode is set. Type a new one to change it (everyone will need the new one).' : 'Not set yet: the family room is closed until you set one.'}</span>
      <input name="family_passcode" type="text" autocomplete="off" minlength="4" placeholder="${s.family_passcode_hash ? 'Leave empty to keep it' : 'Something the family will remember'}" data-optional></label>
    <label class="check"><input type="checkbox" name="noindex" value="1"${s.noindex ? raw(' checked') : ''}> Hide the site from search engines</label>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  ${glassSection(s, w, d.glasses || 0, see)}

  <form class="stack card-form" data-settings-form data-chapters id="chapters">
    <h2>Chapters</h2>
    <p class="field__hint">The order chapters appear on the wall and in the book. Rename any of them.</p>
    <ol class="rows" data-chapter-rows>${d.chapters.map(c => html`<li class="row row--item" data-key="${c.key}"><input value="${(s.chapter_titles || {})[c.key] || ''}" placeholder="${c.prompt.chapter}" aria-label="Title for ${c.prompt.label}">
      <button type="button" class="btn btn--small btn--ghost-dark" data-move="-1" aria-label="Move up">↑</button><button type="button" class="btn btn--small btn--ghost-dark" data-move="1" aria-label="Move down">↓</button></li>`)}</ol>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  <form class="stack card-form" data-settings-form id="book">
    <h2>The book ${see('/admin/book', 'Preview')}</h2>
    <div class="row">${text('book_title', 'Title')}${text('book_subtitle', 'Subtitle')}</div>
    ${area('book_dedication', 'Dedication', '', 3)}
    ${area('book_foreword', 'Foreword', 'A page or two from the family or a friend, before the memories.', 10)}
    ${area('book_imprint', 'Copyright page', 'Who made the book and how it is shared. If the printer gives you an ISBN, add it here. Leave empty to leave it out.', 3)}
    ${area('book_back_text', 'Back cover', 'A few lines about ' + w.them + ' for the back of the printed book. The cover itself is made on the Book & exports page.', 4)}
    ${text('book_closing', 'Last line of the book', 'On the final page, under the count of memories. Leave empty to leave it out.')}
    <label class="field"><span class="field__label">Order inside each chapter</span><span class="field__hint">To put them in your own order, use <a href="/admin/book/arrange">Arrange the memories</a>.</span><select name="book_order">${Object.entries(ORDERS).map(([k, label]) => html`<option value="${k}"${(s.book_order || 'featured') === k ? raw(' selected') : ''}>${label}</option>`)}</select></label>
    <label class="check"><input type="checkbox" name="book_portrait" value="1"${s.book_portrait !== false ? raw(' checked') : ''}> Put the portrait on the title page</label>
    <label class="check"><input type="checkbox" name="book_chapters_on_right" value="1"${s.book_chapters_on_right ? raw(' checked') : ''}> Start each chapter on a right-hand page, the way most printed books do (this adds a blank page before some chapters)</label>
    <label class="check"><input type="checkbox" name="final_domain" value="1"${s.final_domain ? raw(' checked') : ''}> This is the site's permanent address (the book's QR codes use it)</label>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>

  ${owner ? html`<form class="stack card-form" data-settings-form data-limits id="limits">
    <h2>Upload limits</h2>
    <div class="row">${Object.entries(s.limits).map(([k, v]) => html`<label class="field field--small"><span class="field__label">${{ photoMB: 'Photo (MB)', videoMB: 'Video (MB)', audioMB: 'Audio (MB)', maxFiles: 'Files per memory', maxTotalMB: 'MB per memory', reserveGB: 'Keep free (GB)' }[k] || k}</span><input name="${k}" type="number" min="0" value="${v}"></label>`)}</div>
    <button class="btn" type="submit">Save</button><p class="form-note" role="status" data-note></p>
  </form>` : ''}
</section>`;
  return adminPage(ctx, { title: 'Settings', body, scripts: ['/js/uploader.js'] });
}

/* ---------- exports ---------- */

function exportsPage(ctx, d) {
  const owner = d.me.role === 'owner';
  const KIND = { originals: 'Originals', archive: 'Preservation archive', epub: 'Ebook (EPUB)' };
  const finalDomain = ctx.settings.get('final_domain');
  const body = html`<section class="wrap wrap--narrow exports" data-exports>
  <h1>Book &amp; exports</h1>

  <h2 class="section-title">The book</h2>
  ${!finalDomain ? html`<p class="notice"><strong>Not the final address yet.</strong> The QR codes in the book point to ${ctx.siteUrl()}. Once the real domain is set up, tick "permanent address" in Settings before printing.</p>` : ''}
  <p>Preview it, then press <strong>Save as PDF</strong> at the top of the preview (Chrome or Edge on a computer) and choose “Save as PDF” in the print window. Upload the PDF below so it's kept with the archive.</p>
  <form class="stack card-form book-preview" action="/admin/book" method="get" target="_blank">
    <h3>Preview</h3>
    <div class="row">
      <label class="field"><span class="field__label">Edition</span><select name="edition"><option value="public">Public</option><option value="family">Family (adds family-only memories)</option></select></label>
      <label class="field"><span class="field__label">Size</span><select name="trim">${Object.entries(TRIMS).map(([k, t]) => html`<option value="${k}">${k === 'letter' ? 'Letter 8.5 × 11 in (home printing)' : t.name}</option>`)}</select></label>
    </div>
    <label class="check"><input type="checkbox" name="type" value="large"> Larger type, for readers who find small print hard (more pages)</label>
    <label class="check"><input type="checkbox" name="check" value="1"> Mark photos too small to print sharply</label>
    <label class="check"><input type="checkbox" name="bleed" value="1"> Add the printer's bleed (only if the printer asks for it)</label>
    ${(d.untranscribed || []).length ? html`<div class="notice"><p><strong>${d.untranscribed.length === 1 ? '1 voice memo or video in the book has' : `${d.untranscribed.length} voice memos or videos in the book have`} no transcript yet.</strong> The book prints what was said, under the QR code, once someone writes it down in the memory's editor:</p>
      <p>${d.untranscribed.map((u, i) => html`${i ? ', ' : ''}<a href="/admin/e/${u.id}">${u.name}</a> (${u.kind === 'audio' ? 'voice memo' : 'video'})`)}</p></div>` : ''}
    <p class="field__hint">The title, dedication, foreword, copyright page, last line, portrait, the order of memories and right-hand chapter starts are in <a href="/admin/settings#book">Settings</a>; chapter names and order too. Each memory's “In the book” box decides if it's in.</p>
    <button class="btn" type="submit">Preview the book</button>
  </form>
  <p><a href="/admin/book/arrange">Arrange the memories</a>: choose the order they're read in, chapter by chapter.</p>
  <form class="stack card-form book-cover" action="/admin/book/cover" method="get" target="_blank">
    <h3>Cover</h3>
    <p class="field__hint">The printer takes the cover as its own PDF: back, spine and front on one sheet. Its width depends on how many pages the book has, so preview the book first and press “Make the cover” at the top, or type the page count here.</p>
    <div class="row">
      <label class="field"><span class="field__label">Printer</span><select name="trim"><option value="kdp">Amazon KDP 6 × 9 in</option><option value="lulu">Lulu 6 × 9 in</option></select></label>
      <label class="field"><span class="field__label">Pages in the book</span><input name="pages" type="number" min="2" max="1000" inputmode="numeric" required></label>
    </div>
    <div class="row">
      <label class="field"><span class="field__label">Paper (Amazon KDP)</span><select name="paper"><option value="cream">Cream</option><option value="white">White</option></select></label>
      <label class="field"><span class="field__label">Colours</span><select name="tone">${Object.entries(TONES).map(([k, label]) => html`<option value="${k}">${label}</option>`)}</select></label>
    </div>
    <div class="row">
      <label class="field"><span class="field__label">Edition</span><select name="edition"><option value="public">Public</option><option value="family">Family (says so on the back)</option></select></label>
      <label class="field"><span class="field__label">Spine width, if the printer's calculator says otherwise (inches)</span><input name="spine" type="number" step="0.001" min="0" max="3" inputmode="decimal" placeholder="Leave empty"></label>
    </div>
    <p class="field__hint">The back cover's text is in <a href="/admin/settings#book">Settings</a>; the front uses the book's title, subtitle and the portrait.</p>
    <button class="btn" type="submit">Preview the cover</button>
  </form>
  <p class="muted">The same PDF without the print window, on your computer: <code>npm run book -- --edition family --trim lulu</code> (add <code>--bleed</code> if the printer asks for bleed, <code>--large</code> for larger type, <code>--cover</code> to make the cover PDF too).</p>
  <div class="card-form">
    <h3>Book PDF</h3>
    ${d.pdf ? html`<p>Saved: <a href="/admin/book.pdf">the book PDF</a> (${Math.round(d.pdf.size / 1048576)} MB, ${P.fmtDate(d.pdf.created_at)}).</p>` : html`<p class="muted">None uploaded yet.</p>`}
    <label class="btn btn--small" for="pdf-file">Upload the PDF</label><input type="file" id="pdf-file" accept="application/pdf,.pdf" class="sr" data-pdf-file>
    <p class="form-note" data-pdf-note role="status"></p>
  </div>
  ${owner ? html`<div class="card-form" data-notify-form>
    <h3>Tell people the book is ready</h3>
    <p>${d.notify} ${d.notify === 1 ? 'person asked' : 'people asked'} to be emailed once. Each address gets one email, once.</p>
    <label class="field"><span class="field__label">Message</span><textarea name="message" rows="4">The book of memories of ${ctx.settings.words().first} is ready. Thank you for being part of it.</textarea></label>
    <label class="field"><span class="field__label">Link (where to get it)</span><input name="link" type="url" placeholder="https://"></label>
    <button class="btn" type="button" data-notify-send ${d.notify ? '' : raw('disabled')}>Send</button><p class="form-note" role="status" data-note></p>
  </div>` : ''}

  <h2 class="section-title">Downloads</h2>
  <p>Exports are built in the background and kept here until you delete them. Big ones come in parts of up to 3.9 GB (to fit on any USB stick): download every part and unzip them into the same folder.</p>
  <div class="export-row">
    <button class="btn btn--small" data-export="archive" data-edition="public">Make the public archive</button>
    <button class="btn btn--small" data-export="archive" data-edition="family">Make the family archive</button>
    ${owner ? html`<button class="btn btn--small btn--ghost-dark" data-export="originals">Make the originals ZIP (private)</button>` : ''}
    <a class="btn btn--small btn--ghost-dark" href="/admin/memories.csv">Spreadsheet of every memory</a>
  </div>
  <ul class="export-list" data-export-list>${d.exportsList.map(x => html`<li class="export-item" data-export-id="${x.id}" data-status="${x.status}">
    <strong>${KIND[x.kind] || x.kind}</strong>${x.kind !== 'originals' ? html` · ${x.edition}` : ''} · <span class="muted">${P.fmtDateTime(x.created_at)} by ${x.created_by}</span>
    ${x.status === 'done' ? html`<ul>${x.files.map(f => html`<li><a href="/admin/exports/${x.id}/${f.name}">${f.name}</a> <span class="muted">${Math.round(f.bytes / 1048576)} MB</span></li>`)}</ul>`
      : x.status === 'failed' ? html` · <span class="pill pill--warn">failed</span> <span class="muted">${x.error}</span>`
      : html` · <span class="pill">${x.status}${x.progress ? ` ${x.progress.done}/${x.progress.total}` : ''}</span>`}
    <button type="button" class="linkish" data-export-delete="${x.id}">Delete</button></li>`)}</ul>

  <h2 class="section-title">Links to save</h2>
  <p>Videos and posts people linked to rather than uploaded. Other sites don't last forever: download the ones that matter and add them to the memory.</p>
  ${d.links.length || d.elsewhere.length ? html`<ul class="links-list">
    ${d.links.map(l => html`<li><a href="${l.link_url}" rel="noopener nofollow" target="_blank">${l.link_url}</a> <span class="muted">from ${l.name} · <a href="/admin/e/${l.id}">${l.id}</a> (${l.status}${l.visibility === 'family' ? ', family only' : ''})</span></li>`)}
    ${d.elsewhere.map(l => html`<li><a href="${l.url}" rel="noopener" target="_blank">${l.title}</a> <span class="muted">${ctx.settings.words().first} elsewhere${l.by ? ` · ${l.by}` : ''}</span></li>`)}
  </ul>` : html`<p class="muted">None yet.</p>`}
</section>`;
  return adminPage(ctx, { title: 'Book & exports', body, scripts: ['/js/uploader.js'] });
}

/* ---------- health ---------- */

function health(ctx, d) {
  const h = d.h;
  const ok = (good, text) => html`<span class="pill ${good ? 'pill--ok' : 'pill--warn'}">${good ? '✓' : '⚠'} ${text}</span>`;
  const ago = hrs => hrs == null ? 'never' : hrs < 1 ? 'under an hour ago' : hrs < 48 ? `${Math.round(hrs)} hours ago` : `${Math.round(hrs / 24)} days ago`;
  const body = html`<section class="wrap wrap--narrow health">
  <h1>Health</h1>
  <div class="health__grid">
    <div class="card-form"><h2>Disk</h2>
      <p>${ok(!h.disk.low, h.disk.low ? 'Running low' : 'Room to spare')}</p>
      <p>${h.disk.freeGB == null ? 'Unknown' : `${h.disk.freeGB} GB free of ${h.disk.totalGB} GB`}. Keeps ${h.disk.reserveGB} GB free; uploads in progress need ${h.disk.uploadingMB} MB.</p>
      <ul class="plain">${(h.media || []).map(v => html`<li>${v.kind}: ${v.n} files, ${Math.round((v.bytes || 0) / 1048576)} MB</li>`)}</ul></div>
    <div class="card-form"><h2>Backups</h2>
      <p>${ok(!h.backup.stale, h.backup.stale ? 'Stale' : 'Current')}</p>
      <p>Last copy on the server: ${h.backup.last ? html`${h.backup.last.file}, ${ago(h.backup.localAgeHours)}` : 'none yet'}.</p>
      <p>Off-site: ${h.offsite.on ? html`last sent ${ago(h.backup.offsiteAgeHours)} to ${h.offsite.bucket}/${h.offsite.prefix}` : 'not set up'}.</p>
      ${h.offsite.on ? html`<p>Originals still to send: ${h.offsite.backlog} (${h.offsite.backlogMB} MB).${h.offsite.lastVerify ? html` Last check of the off-site copies: ${P.fmtDateTime(h.offsite.lastVerify.at)}${h.offsite.lastVerify.missing ? `, ${h.offsite.lastVerify.missing} re-sent` : ', all there'}.` : ''}</p>` : ''}
      ${h.offsite.lastError ? html`<p class="form-error">Last off-site error (${P.fmtDateTime(Date.parse(h.offsite.lastErrorAt))}): ${h.offsite.lastError}</p>` : ''}
      ${h.integrity ? html`<p>Spot check of stored originals: ${h.integrity.checked} checked, ${h.integrity.bad.length ? html`<strong>${h.integrity.bad.length} don't match</strong>` : 'all match'} (${P.fmtDateTime(h.integrity.at)}).</p>` : ''}
      ${ctx.mod.role === 'owner' ? html`<p><button class="btn btn--small" data-backup-now>Back up now</button> <span class="form-note" role="status" data-note></span></p>` : ''}</div>
    <div class="card-form"><h2>Tools</h2>
      <p>${ok(h.tools.ffmpeg, 'ffmpeg (video, voice)')} ${ok(!!h.tools.heif, 'HEIC (iPhone photos)')} ${ok(h.tools.tonemap, 'HDR video')}</p>
      <p>Email ${ok(d.mail.configured, d.mail.configured ? (d.mail.provider === 'ses' ? 'Amazon SES' : 'Mailgun') : 'not set up')}</p>
      <p>Database ${ok(h.db, h.db ? 'OK' : 'not answering')}</p></div>
    <div class="card-form"><h2>Background work</h2>
      <ul class="plain">${Object.entries(h.jobs).map(([lane, s]) => html`<li><strong>${lane}</strong>: ${s.queued || 0} waiting, ${s.running || 0} running, ${s.failed || 0} failed</li>`)}</ul></div>
  </div>
  ${d.failedMedia.length ? html`<h2 class="section-title">Files that couldn't be processed</h2><ul class="plain">${d.failedMedia.map(m => html`<li>${m.kind} ${m.original_name ? `(${m.original_name})` : ''} in <a href="/admin/e/${m.entry_id}#media-${m.id}">${m.entry_id}</a>: <span class="muted">${m.error}</span></li>`)}</ul>` : ''}
  ${d.failed.length ? html`<h2 class="section-title">Failed jobs</h2><ul class="plain">${d.failed.map(j => html`<li><strong>${j.kind}</strong> <span class="muted">${P.fmtDateTime(j.updated_at || j.created_at)} · ${j.error}</span> <button type="button" class="linkish" data-job-retry="${j.id}">Retry</button></li>`)}</ul>` : ''}
</section>`;
  return adminPage(ctx, { title: 'Health', body });
}

function audit(ctx, d) {
  const body = html`<section class="wrap wrap--narrow">
  <h1>Log</h1>
  <p class="muted">Everything moderators did, newest first.</p>
  <ol class="log log--big">${d.rows.map(a => html`<li><span class="muted">${P.fmtDateTime(a.at)}</span> <strong>${a.actor}</strong> ${a.action}${a.entry_id ? html` <a href="/admin/e/${a.entry_id}">${a.entry_id}</a>` : ''}${a.detail && a.detail !== 'null' ? html` <span class="muted">${String(a.detail).slice(0, 200)}</span>` : ''}</li>`)}</ol>
  <p class="pager">${d.offset ? html`<a href="/admin/audit?offset=${Math.max(0, d.offset - 200)}">← Newer</a>` : ''} ${d.more ? html`<a href="/admin/audit?offset=${d.offset + 200}">Older →</a>` : ''}</p>
</section>`;
  return adminPage(ctx, { title: 'Log', body });
}

/* ---------- arranging the book ---------- */

function arrange(ctx, d) {
  const total = d.chapters.reduce((n, c) => n + c.entries.length, 0);
  const snippet = e => { const t = String(e.title || e.body || '').replace(/\s+/g, ' ').trim(); return t.length > 110 ? t.slice(0, 107) + '…' : t; };
  const has = e => {
    const n = k => e.media.filter(m => m.kind === k && m.status === 'ready').length;
    return [n('photo') && (n('photo') === 1 ? '1 photo' : n('photo') + ' photos'), n('audio') && 'voice memo', n('video') && 'video'].filter(Boolean).join(' · ');
  };
  const body = html`<section class="wrap wrap--narrow arrange">
  <h1>Arrange the book</h1>
  <p>Put the memories in each chapter in the order you want them read, then save. Chapters themselves are ordered in <a href="/admin/settings#chapters">Settings</a>.</p>
  <p class="muted">${d.order === 'hand' ? 'The book uses this order now.' : html`Right now the book puts them ${(ORDERS[d.order] || ORDERS.featured).charAt(0).toLowerCase() + (ORDERS[d.order] || ORDERS.featured).slice(1)}. Saving here switches it to your order; you can switch back in <a href="/admin/settings#book">Settings</a>.`}
    New memories go at the end of their chapter until you move them. To move one to another chapter, use its Edit page.</p>
  ${total ? html`<form class="stack" data-arrange-form>
    ${d.chapters.map(c => html`<section class="card-form arrange__chapter" aria-labelledby="ch-${c.key}"><h2 id="ch-${c.key}">${c.title} <span class="muted">(${c.entries.length})</span></h2>
      <ol class="rows">${c.entries.map(e => html`<li class="row row--item arrange__item" data-id="${e.id}">
        <div class="arrange__what"><strong>${e.name}</strong>${e.visibility === 'family' ? html` <span class="pill">family only</span>` : ''}${e.featured ? html` <span class="pill">featured</span>` : ''}
          <span class="arrange__snippet">${snippet(e)}</span>${has(e) ? html`<span class="muted arrange__has">${has(e)}</span>` : ''}</div>
        <button type="button" class="btn btn--small btn--ghost-dark" data-move="-1" aria-label="Move up: ${e.name}">↑</button>
        <button type="button" class="btn btn--small btn--ghost-dark" data-move="1" aria-label="Move down: ${e.name}">↓</button>
        <button type="button" class="linkish" data-move-top aria-label="To the top of the chapter: ${e.name}">Top</button>
        <a class="linkish" href="/admin/e/${e.id}" aria-label="Edit: ${e.name}">Edit</a></li>`)}</ol></section>`)}
    <div class="arrange__save"><button class="btn" type="submit">Save this order</button> <a href="/admin/book" target="_blank" rel="noopener">Preview the book ↗</a>
      <p class="form-note" role="status" data-note></p></div>
  </form>` : html`<p class="notice">No memories are in the book yet. Approve some with “In the book” ticked and they'll show up here.</p>`}
</section>`;
  return adminPage(ctx, { title: 'Arrange the book', body });
}

module.exports = { setup, login, code, confirm, queue, requests, editor, people, settings, exportsPage, arrange, health, audit };
