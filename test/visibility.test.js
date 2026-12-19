'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { boot, makeEntry, FORM, form, H, OWNER } = require('./helpers');

let t;
after(async () => { await t.close(); });
beforeEach(() => H.resetLimits());

const PENDING_TXT = 'PENDINGTEXT-zq1';
const PUBLIC_TXT = 'PUBLICTEXT-zq2';
const FAMILY_TXT = 'FAMILYONLYTEXT-zq3';

const state = {};
before(async () => {
  t = await boot();
  t.app.settings.set('family_passcode_hash', t.app.hashPasscode('secret1'));
  state.pending = await makeEntry(t.app, { name: 'Pending Pat', body: PENDING_TXT });
  state.pub = await makeEntry(t.app, { name: 'Public Pam', body: PUBLIC_TXT, relationship: 'friend' }, { approve: true });
  // family-only, with advice prompt so it would show on /notes if it leaked
  state.fam = await makeEntry(t.app, { name: 'Family Fay', body: FAMILY_TXT, visibility: 'family', prompt: 'advice' }, { approve: true });
  state.pubNotes = await makeEntry(t.app, { name: 'Notes Nan', body: 'NOTESPUB-zq4', prompt: 'advice' }, { approve: true });
});

test('a pending memory is nowhere public', async () => {
  const { id } = state.pending;
  assert.equal((await t.request('GET', '/m/' + id)).status, 404);
  const home = await t.request('GET', '/');
  assert.equal(home.status, 200);
  assert.ok(!home.text.includes(PENDING_TXT) && !home.text.includes(id));
  const wall = await t.request('GET', '/api/wall');
  assert.ok(!wall.text.includes(PENDING_TXT));
  assert.ok(!wall.json.html.includes(id));
  const sm = await t.request('GET', '/sitemap.xml');
  assert.ok(!sm.text.includes(id));
});

test('an approved public memory shows on /, the wall API, its own page and the sitemap', async () => {
  const { id } = state.pub;
  const home = await t.request('GET', '/');
  assert.ok(home.text.includes(PUBLIC_TXT) || home.text.includes(id), 'home lists it');
  const wall = await t.request('GET', '/api/wall');
  assert.equal(wall.status, 200);
  assert.ok(wall.json.html.includes(PUBLIC_TXT) || wall.json.html.includes(id));
  const page = await t.request('GET', '/m/' + id);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(PUBLIC_TXT));
  assert.ok((await t.request('GET', '/sitemap.xml')).text.includes('/m/' + id));
});

test('an approved family-only memory never reaches public surfaces', async () => {
  const { id } = state.fam;
  for (const p of ['/', '/api/wall', '/api/wall?scope=family', '/notes', '/sitemap.xml', '/about', '/api/wall?has=photo&chapter=advice']) {
    const r = await t.request('GET', p);
    assert.ok(!r.text.includes(FAMILY_TXT), p + ' leaked the text');
    assert.ok(!r.text.includes(id), p + ' leaked the id');
  }
  // sanity: the public /notes does list the public advice memory
  assert.ok((await t.request('GET', '/notes')).text.includes('NOTESPUB-zq4'));
});

test('/m/ID for a family-only memory shows the gate, then the memory with the family cookie', async () => {
  const { id } = state.fam;
  const gate = await t.request('GET', '/m/' + id);
  assert.equal(gate.status, 200);
  assert.ok(!gate.text.includes(FAMILY_TXT));
  assert.match(gate.text, /passcode/i);

  // wrong passcode: 401, no cookie
  const wrong = await t.request('POST', '/family', { headers: FORM, body: form({ passcode: 'nope', next: '/m/' + id }) });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.headers.getSetCookie().length, 0);

  const ok = await t.request('POST', '/family', { headers: FORM, body: form({ passcode: 'secret1', next: '/m/' + id }) });
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), '/m/' + id);
  const set = ok.headers.getSetCookie().find(c => c.startsWith('fam='));
  assert.ok(set, 'fam cookie set');
  assert.match(set, /HttpOnly/);
  const cookie = set.split(';')[0];

  const page = await t.request('GET', '/m/' + id, { cookie });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(FAMILY_TXT));
  assert.match(page.headers.get('cache-control'), /private/);

  // the family cookie still does not put it on the public wall
  assert.ok(!(await t.request('GET', '/', { cookie })).text.includes(FAMILY_TXT));
  assert.ok(!(await t.request('GET', '/sitemap.xml', { cookie })).text.includes(id));
  // but the family room has it
  assert.ok((await t.request('GET', '/family', { cookie })).text.includes(FAMILY_TXT));
  assert.ok((await t.request('GET', '/api/wall?scope=family', { cookie })).json.html.includes(id));
});

test('a forged or garbage family cookie does not open the gate', async () => {
  const { id } = state.fam;
  for (const c of ['fam=garbage', 'fam=' + encodeURIComponent('abc.def'), 'mod=nothing']) {
    const r = await t.request('GET', '/m/' + id, { cookie: c });
    assert.ok(!r.text.includes(FAMILY_TXT), c);
  }
});

test('a moderator sees pending and family memories', async () => {
  const cookie = t.modCookie(OWNER);
  assert.equal((await t.request('GET', '/m/' + state.pending.id, { cookie })).status, 200);
  assert.ok((await t.request('GET', '/m/' + state.fam.id, { cookie })).text.includes(FAMILY_TXT));
});

test('bookEntries: public excludes family-only and book=false; family includes family-only with book consent', async () => {
  const noBook = await makeEntry(t.app, { name: 'No Book', body: 'NOBOOK-zq5', book: false }, { approve: true });
  const famNoBook = await makeEntry(t.app, { name: 'Fam No Book', body: 'FAMNOBOOK-zq6', visibility: 'family', book: false }, { approve: true });
  const ids = ed => t.app.entries.bookEntries(ed).flatMap(c => c.entries.map(e => e.id));
  const pub = ids('public'), fam = ids('family');
  assert.ok(pub.includes(state.pub.id));
  assert.ok(!pub.includes(state.fam.id), 'family-only not in the public book');
  assert.ok(!pub.includes(noBook.id));
  assert.ok(!pub.includes(state.pending.id));
  assert.ok(fam.includes(state.fam.id), 'family-only is in the family book');
  assert.ok(fam.includes(state.pub.id));
  assert.ok(!fam.includes(noBook.id));
  assert.ok(!fam.includes(famNoBook.id));
  assert.ok(!fam.includes(state.pending.id));
});

test('moderatorEdit cannot widen consent but can narrow it', async () => {
  const { entries } = t.app;
  // family -> public: refused
  assert.throws(() => entries.moderatorEdit(state.fam.id, { visibility: 'public' }, OWNER), e => e.status === 400);
  assert.equal(entries.get(state.fam.id).visibility, 'family');
  // book false -> true: refused
  const nb = await makeEntry(t.app, { name: 'Edit NB', body: 'x', book: false }, { approve: true });
  assert.throws(() => entries.moderatorEdit(nb.id, { book: true }, OWNER), e => e.status === 400);
  assert.equal(entries.get(nb.id).book, 0);
  // narrowing is allowed
  const a = await makeEntry(t.app, { name: 'Narrow', body: 'x' }, { approve: true });
  const r = entries.moderatorEdit(a.id, { visibility: 'family', book: false }, OWNER);
  assert.equal(r.visibility, 'family');
  assert.equal(r.book, 0);
  // setting the same value is not a widening
  assert.doesNotThrow(() => entries.moderatorEdit(a.id, { visibility: 'family', book: false }, OWNER));
  // and the same through the admin API
  const b = await makeEntry(t.app, { name: 'Narrow2', body: 'x' }, { approve: true });
  const cookie = t.modCookie(OWNER);
  const bad = await t.api('POST', `/admin/api/e/${state.fam.id}/edit`, { cookie, body: { visibility: 'public' } });
  assert.equal(bad.status, 400);
  const good = await t.api('POST', `/admin/api/e/${b.id}/edit`, { cookie, body: { visibility: 'family' } });
  assert.equal(good.status, 200);
  assert.equal(good.json.entry.visibility, 'family');
});

test('hiding an approved memory removes it from public surfaces', async () => {
  const e = await makeEntry(t.app, { name: 'Hide Me', body: 'HIDEME-zq7' }, { approve: true });
  assert.ok((await t.request('GET', '/m/' + e.id)).text.includes('HIDEME-zq7'));
  t.app.entries.moderate(e.id, 'hide', OWNER);
  assert.equal((await t.request('GET', '/m/' + e.id)).status, 404);
  assert.ok(!(await t.request('GET', '/')).text.includes('HIDEME-zq7'));
  assert.ok(!(await t.request('GET', '/sitemap.xml')).text.includes(e.id));
});

test('media access: public, hidden, family, pending', async () => {
  const pub = await makeEntry(t.app, { name: 'Photo Pub', body: 'x' }, { photo: true, approve: true });
  const fam = await makeEntry(t.app, { name: 'Photo Fam', body: 'x', visibility: 'family' }, { photo: true, approve: true });
  const pen = await makeEntry(t.app, { name: 'Photo Pen', body: 'x' }, { photo: true });
  const famCookie = (await t.request('POST', '/family', { headers: FORM, body: form({ passcode: 'secret1', next: '/family' }) }))
    .headers.getSetCookie().find(c => c.startsWith('fam=')).split(';')[0];

  // public approved photo
  const r = await t.request('GET', `/media/${pub.mediaId}/480.jpg`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control'), /^public/);
  assert.match(r.headers.get('content-type'), /image\/jpeg/);
  assert.ok(r.buf.length > 100);

  // family photo: 404 without cookie, private with
  assert.equal((await t.request('GET', `/media/${fam.mediaId}/480.jpg`)).status, 404);
  const rf = await t.request('GET', `/media/${fam.mediaId}/480.jpg`, { cookie: famCookie });
  assert.equal(rf.status, 200);
  assert.match(rf.headers.get('cache-control'), /private/);

  // pending: 404 for the public, 200 for a moderator
  assert.equal((await t.request('GET', `/media/${pen.mediaId}/480.jpg`)).status, 404);
  assert.equal((await t.request('GET', `/media/${pen.mediaId}/480.jpg`, { cookie: t.modCookie() })).status, 200);

  // originals are moderator-only
  assert.equal((await t.request('GET', `/media/${pub.mediaId}/original`)).status, 404);
  assert.equal((await t.request('GET', `/media/${pub.mediaId}/original.jpg`, { cookie: t.modCookie() })).status, 200);

  // hidden media is not served publicly (nor shown on the memory page)
  t.app.db.prepare('UPDATE media SET hidden = 1 WHERE id = ?').run(pub.mediaId);
  assert.equal((await t.request('GET', `/media/${pub.mediaId}/480.jpg`)).status, 404);
  assert.ok(!(await t.request('GET', '/m/' + pub.id)).text.includes(pub.mediaId));
  // the family cookie does not see hidden media either
  assert.equal((await t.request('GET', `/media/${pub.mediaId}/480.jpg`, { cookie: famCookie })).status, 404);

  // bad variants
  assert.equal((await t.request('GET', `/media/${fam.mediaId}/../../etc`, { cookie: famCookie })).status, 404);
  assert.equal((await t.request('GET', `/media/${fam.mediaId}/nope.jpg`, { cookie: famCookie })).status, 404);
});
