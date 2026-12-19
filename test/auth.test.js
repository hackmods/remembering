'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, FORM, form, H, OWNER } = require('./helpers');

let t;
before(async () => { t = await boot(); });
after(async () => { await t.close(); });
beforeEach(() => { H.resetLimits(); t.mails.length = 0; });

const codeOf = m => (/\b(\d{6})\b/.exec(m.text) || [])[1];

test('/auth/start for a non-member sends no email but shows the same page as for the owner', async () => {
  const stranger = await t.request('POST', '/auth/start', { headers: FORM, body: form({ email: 'stranger@example.test' }) });
  assert.equal(stranger.status, 200);
  assert.equal(t.mails.length, 0, 'no email for a non-member');

  const owner = await t.request('POST', '/auth/start', { headers: FORM, body: form({ email: OWNER }) });
  assert.equal(owner.status, 200);
  assert.equal(t.mails.length, 1);
  assert.equal(t.mails[0].to, OWNER);
  assert.match(t.mails[0].text, /\b\d{6}\b/);
  assert.match(t.mails[0].text, /\/auth\/verify\?t=/);

  // The two pages differ only by the address typed in.
  const norm = (r, e) => r.text.split(e).join('EMAIL').split(encodeURIComponent(e)).join('EMAIL');
  assert.equal(norm(stranger, 'stranger@example.test'), norm(owner, OWNER));
  assert.ok(!stranger.text.includes('not a moderator'));
});

test('/auth/start rejects a malformed email with 400', async () => {
  const r = await t.request('POST', '/auth/start', { headers: FORM, body: form({ email: 'nope' }) });
  assert.equal(r.status, 400);
  assert.equal(t.mails.length, 0);
});

test('the emailed code signs the owner in and sets the mod cookie', async () => {
  await t.request('POST', '/auth/start', { headers: FORM, body: form({ email: OWNER, next: '/admin?tab=approved' }) });
  const code = codeOf(t.mails[0]);
  assert.ok(code);
  const wrong = await t.request('POST', '/auth/code', { headers: FORM, body: form({ email: OWNER, code: code === '000000' ? '111111' : '000000' }) });
  assert.equal(wrong.status, 401);
  const r = await t.request('POST', '/auth/code', { headers: FORM, body: form({ email: OWNER, code, next: '/admin?tab=approved' }) });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/admin?tab=approved');
  const set = r.headers.getSetCookie().find(c => c.startsWith('mod='));
  assert.ok(set && /HttpOnly/.test(set) && /SameSite=Lax/.test(set));
  const admin = await t.request('GET', '/admin', { cookie: set.split(';')[0] });
  assert.equal(admin.status, 200);
  // the code is single-use
  const reuse = await t.request('POST', '/auth/code', { headers: FORM, body: form({ email: OWNER, code }) });
  assert.equal(reuse.status, 401);
});

test('the emailed link needs a confirming POST, and works once', async () => {
  await t.request('POST', '/auth/start', { headers: FORM, body: form({ email: OWNER }) });
  const tok = decodeURIComponent(/auth\/verify\?t=([^\s"&<]+)/.exec(t.mails[0].text)[1]);
  const peek = await t.request('GET', '/auth/verify?t=' + encodeURIComponent(tok));
  assert.equal(peek.status, 200);
  // GET does not consume it
  assert.equal((await t.request('GET', '/auth/verify?t=' + encodeURIComponent(tok))).status, 200);
  const r = await t.request('POST', '/auth/verify', { headers: FORM, body: form({ t: tok }) });
  assert.equal(r.status, 303);
  assert.ok(r.headers.getSetCookie().some(c => c.startsWith('mod=')));
  assert.equal((await t.request('GET', '/auth/verify?t=' + encodeURIComponent(tok))).status, 410);
  assert.equal((await t.request('POST', '/auth/verify', { headers: FORM, body: form({ t: tok }) })).status, 410);
});

test('auth.startSession is null for a non-member', () => {
  assert.equal(t.app.auth.startSession('stranger@example.test'), null);
  assert.equal(t.app.auth.startSession('not an email'), null);
  assert.equal(t.app.auth.member('stranger@example.test'), null);
  const o = t.app.auth.startSession(OWNER);
  assert.equal(o.member.role, 'owner');
  assert.ok(t.app.auth.sessionMember(o.token));
  assert.equal(t.app.auth.sessionMember('garbage'), null);
});

test('inviting a moderator lets them sign in; removing them ends their sessions at once', async () => {
  const { auth } = t.app;
  const email = 'mod1@example.test';
  assert.equal(auth.startSession(email), null);
  const m = auth.invite(email, 'Mo Derator', 'moderator', OWNER);
  assert.equal(m.role, 'moderator');
  const s = auth.startSession(email);
  assert.ok(s);
  const s2 = auth.startSession(email);
  assert.equal(auth.sessionMember(s.token).email, email);
  assert.equal(auth.sessionMember(s2.token).email, email);
  // they can use the admin pages over HTTP
  assert.equal((await t.request('GET', '/admin', { cookie: 'mod=' + s.token })).status, 200);

  auth.remove(email);
  assert.equal(auth.sessionMember(s.token), null);
  assert.equal(auth.sessionMember(s2.token), null);
  assert.equal((await t.request('GET', '/admin', { cookie: 'mod=' + s.token })).status, 302);
  assert.equal(auth.startSession(email), null);
  // and no email goes out when a removed moderator asks for a link
  await t.request('POST', '/auth/start', { headers: FORM, body: form({ email }) });
  assert.equal(t.mails.length, 0);
  // an owner named in ADMIN_EMAILS can't be removed here
  assert.throws(() => auth.remove(OWNER), e => e.status === 400);
});

test('a moderator who is not an owner cannot manage moderators (403); an owner can', async () => {
  const email = 'mod2@example.test';
  t.app.auth.invite(email, 'Mod Two', 'moderator', OWNER);
  const cookie = t.modCookie(email);
  const r = await t.api('POST', '/admin/api/moderators', { cookie, body: { email: 'new@example.test', name: 'N', role: 'owner', send: false } });
  assert.equal(r.status, 403);
  assert.equal(t.app.auth.member('new@example.test'), null);
  const rm = await t.api('POST', '/admin/api/moderators/remove', { cookie, body: { email: OWNER } });
  assert.equal(rm.status, 403);
  // page too
  const page = await t.request('GET', '/admin/people', { cookie });
  assert.equal(page.status, 200); // moderators may see the list…
  // …but the originals export is owner-only
  assert.equal((await t.api('POST', '/admin/api/exports', { cookie, body: { kind: 'originals' } })).status, 403);

  const ok = await t.api('POST', '/admin/api/moderators', { cookie: t.modCookie(OWNER), body: { email: 'new@example.test', name: 'N', send: false } });
  assert.equal(ok.status, 200);
  assert.equal(t.app.auth.member('new@example.test').role, 'moderator');
  // owner can remove; cannot remove self
  assert.equal((await t.api('POST', '/admin/api/moderators/remove', { cookie: t.modCookie(OWNER), body: { email: OWNER } })).status, 400);
  assert.equal((await t.api('POST', '/admin/api/moderators/remove', { cookie: t.modCookie(OWNER), body: { email: 'new@example.test' } })).status, 200);
  assert.equal(t.app.auth.member('new@example.test'), null);
});

test('admin routes: no cookie redirects to login (pages) or 401 (API)', async () => {
  const r = await t.request('GET', '/admin');
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^\/admin\/login/);
  assert.equal((await t.request('GET', '/admin/settings')).status, 302);
  assert.equal((await t.request('GET', '/admin/exports')).status, 302);
  const a = await t.api('POST', '/admin/api/moderators', { body: { email: 'x@example.test' } });
  assert.equal(a.status, 401);
  assert.equal((await t.request('GET', '/admin/login')).status, 200);
  // a signed-in moderator hitting /admin/login is sent on to /admin
  const again = await t.request('GET', '/admin/login', { cookie: t.modCookie() });
  assert.equal(again.status, 302);
  assert.equal(again.headers.get('location'), '/admin');
});

test('logout ends the session', async () => {
  const cookie = t.modCookie();
  assert.equal((await t.request('GET', '/admin', { cookie })).status, 200);
  const r = await t.request('POST', '/auth/logout', { cookie });
  assert.equal(r.status, 303);
  assert.equal((await t.request('GET', '/admin', { cookie })).status, 302);
});

test('cross-site form posts are refused', async () => {
  const evil = await t.request('POST', '/auth/start', { headers: Object.assign({ Origin: 'https://evil.example' }, FORM), body: form({ email: OWNER }) });
  assert.equal(evil.status, 403);
  assert.equal(t.mails.length, 0);
  const site = await t.request('POST', '/auth/start', { headers: Object.assign({ 'Sec-Fetch-Site': 'cross-site' }, FORM), body: form({ email: OWNER }) });
  assert.equal(site.status, 403);
  assert.equal(t.mails.length, 0);
  for (const p of ['/auth/code', '/auth/verify', '/auth/logout', '/family']) {
    const r = await t.request('POST', p, { headers: Object.assign({ Origin: 'https://evil.example' }, FORM), body: form({ email: OWNER, code: '123456', passcode: 'x' }) });
    assert.equal(r.status, 403, p);
  }
  // same-origin and "none" are fine
  const own = await t.request('POST', '/auth/start', { headers: Object.assign({ Origin: t.base, 'Sec-Fetch-Site': 'same-origin' }, FORM), body: form({ email: OWNER }) });
  assert.equal(own.status, 200);
});

test('JSON APIs refuse a request without X-Memorial', async () => {
  assert.equal((await t.request('POST', '/api/drafts')).status, 403);
  assert.equal((await t.request('POST', '/api/entries', { body: {} })).status, 403);
  assert.equal((await t.request('POST', '/api/glass')).status, 403);
  assert.equal((await t.request('POST', '/admin/api/moderators', { cookie: t.modCookie(), body: { email: 'q@example.test' } })).status, 403);
  t.app.settings.set('glass_enabled', true);
  assert.equal((await t.api('POST', '/api/glass')).status, 200);
  // GET needs no header
  assert.equal((await t.request('GET', '/api/wall')).status, 200);
});

test('consumeCode: a wrong code fails; five wrong codes lock the code out even for the right one', () => {
  const { auth } = t.app;
  const email = 'lock@example.test';
  auth.invite(email, 'Lock', 'moderator', OWNER);
  const s = auth.startSignIn(email);
  assert.match(s.code, /^\d{6}$/);
  const wrong = s.code === '123456' ? '654321' : '123456';
  assert.deepEqual(auth.consumeCode(email, wrong), { ok: false, error: 'bad_code' });
  assert.equal(auth.consumeCode(email, '12').ok, false);
  assert.equal(auth.consumeCode(email, '').error, 'bad_code');
  for (let i = 0; i < 3; i++) assert.equal(auth.consumeCode(email, wrong).error, 'bad_code');
  assert.equal(auth.consumeCode(email, wrong).error, 'too_many');
  // locked out: the right code no longer works
  const late = auth.consumeCode(email, s.code);
  assert.equal(late.ok, false);
  // the link for that same sign-in is dead too (one attempt = one link)
  assert.equal(auth.consumeLink(s.token).ok, false);

  // a fresh sign-in works again
  const s2 = auth.startSignIn(email);
  const ok = auth.consumeCode(email, s2.code);
  assert.equal(ok.ok, true);
  assert.equal(ok.email, email);
  assert.equal(auth.consumeCode(email, s2.code).ok, false, 'single use');
});

test('a newer sign-in email invalidates the older one', () => {
  const { auth } = t.app;
  const a = auth.startSignIn(OWNER);
  const b = auth.startSignIn(OWNER);
  assert.equal(auth.peekLink(a.token).ok, false);
  assert.equal(auth.peekLink(b.token).ok, true);
  assert.equal(auth.consumeLink(a.token).ok, false);
  assert.equal(auth.consumeLink(b.token).ok, true);
});

test('code expires after 20 minutes', async () => {
  let clock = Date.now();
  const env = await boot({ now: () => clock });
  try {
    const s = env.app.auth.startSignIn(OWNER);
    clock += 21 * 60000;
    assert.equal(env.app.auth.consumeCode(OWNER, s.code).ok, false);
    assert.equal(env.app.auth.consumeLink(s.token).ok, false);
  } finally { await env.close(); }
});

test('sign-in email requests are rate limited per mailbox (429 after 4)', async () => {
  const email = 'ratelimit@example.test';
  t.app.auth.invite(email, 'RL', 'moderator', OWNER);
  const codes = [];
  for (let i = 0; i < 4; i++) {
    const r = await t.request('POST', '/auth/start', { headers: FORM, body: form({ email }) });
    codes.push(r.status);
  }
  assert.deepEqual(codes, [200, 200, 200, 200]);
  const r = await t.request('POST', '/auth/start', { headers: FORM, body: form({ email }) });
  assert.equal(r.status, 429);
  assert.equal(t.mails.length, 4);
});

test('backup tokens: created, accepted as bearer, revocable', () => {
  const { auth } = t.app;
  const raw = auth.newBackupToken('t', OWNER);
  assert.match(raw, /^rmb_/);
  assert.ok(auth.backupToken(raw));
  assert.equal(auth.backupToken('rmb_nope'), null);
  const id = auth.listTokens()[0].id;
  auth.revokeToken(id);
  assert.equal(auth.backupToken(raw), null);
});
