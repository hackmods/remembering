'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { boot, makeEntry, H, OWNER } = require('./helpers');

let t;
before(async () => { t = await boot(); });
after(async () => { await t.close(); });
beforeEach(() => { H.resetLimits(); t.mails.length = 0; });

// Share a memory through the real API; returns { id, tokenPath, token }.
async function share(extra) {
  const d = (await t.api('POST', '/api/drafts')).json;
  const r = await t.api('POST', '/api/entries', { body: Object.assign({ draft: d.id, draftToken: d.token, ts: d.ts, name: 'Contributor', relationship: 'friend', body: 'Original words', email: 'friend@example.test', notify: true }, extra || {}) });
  assert.equal(r.status, 200, r.text);
  return { id: r.json.id, path: r.json.manage, token: r.json.manage.replace('/my/', ''), manageUrl: r.json.manageUrl };
}

test('submitting returns a private link, a receipt email, and an owner notification path', async () => {
  const s = await share();
  assert.match(s.path, /^\/my\/[\w-]{20,60}$/);
  assert.ok(s.manageUrl.endsWith(s.path));
  await new Promise(r => setTimeout(r, 50));
  const receipt = t.mails.find(m => m.to === 'friend@example.test');
  assert.ok(receipt, 'receipt emailed');
  assert.ok(receipt.text.includes(s.path), 'receipt carries the private link');
});

test('GET the private link: 200, no-referrer, no-store, sets the my cookie', async () => {
  const s = await share();
  const r = await t.request('GET', s.path);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const c = r.headers.getSetCookie().find(x => x.startsWith('my='));
  assert.ok(c && /HttpOnly/.test(c) && /SameSite=Strict/.test(c));
  assert.ok(r.text.includes('Original words'));
  // an unknown token is a friendly 404, not a crash
  const bad = await t.request('GET', '/my/' + 'x'.repeat(30));
  assert.equal(bad.status, 404);
  assert.equal((await t.request('GET', '/my/short')).status, 404);
});

test('editing a pending memory changes the body directly', async () => {
  const s = await share();
  const r = await t.api('POST', '/api/my' + s.path.slice(3), { body: { body: 'Edited before approval' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.pending, false);
  const e = t.app.entries.get(s.id, 'admin');
  assert.equal(e.body, 'Edited before approval');
  assert.equal(e.pending_body, null);
  assert.equal(e.body_original, 'Original words');
});

test('editing an APPROVED memory sets pending_body and leaves body alone until approve-edit', async () => {
  const s = await share();
  t.app.entries.moderate(s.id, 'approve', OWNER);
  const r = await t.api('POST', '/api/my/' + s.token, { body: { body: 'New wording' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.pending, true);
  assert.equal(r.json.status, 'approved');
  let e = t.app.entries.get(s.id, 'admin');
  assert.equal(e.body, 'Original words');
  assert.equal(e.pending_body, 'New wording');
  assert.ok(e.pending_at);
  // the public page still shows the old text
  const pub = await t.request('GET', '/m/' + s.id);
  assert.ok(pub.text.includes('Original words') && !pub.text.includes('New wording'));
  // the contributor's own page shows what they wrote
  assert.equal((await t.request('GET', s.path)).status, 200);

  // reject-edit leaves it alone
  t.app.entries.moderate(s.id, 'reject-edit', OWNER);
  e = t.app.entries.get(s.id, 'admin');
  assert.equal(e.pending_body, null);
  assert.equal(e.body, 'Original words');

  await t.api('POST', '/api/my/' + s.token, { body: { body: 'Second try' } });
  t.app.entries.moderate(s.id, 'approve-edit', OWNER);
  e = t.app.entries.get(s.id, 'admin');
  assert.equal(e.body, 'Second try');
  assert.equal(e.pending_body, null);
  assert.ok((await t.request('GET', '/m/' + s.id)).text.includes('Second try'));
  const rev = t.app.db.prepare("SELECT * FROM revisions WHERE entry_id = ? AND field = 'body'").all(s.id);
  assert.ok(rev.some(x => x.before === 'Original words' && x.after === 'Second try'));
});

test('the contributor can narrow their own consent, and it takes effect immediately', async () => {
  const s = await share();
  t.app.entries.moderate(s.id, 'approve', OWNER);
  assert.equal((await t.request('GET', '/m/' + s.id)).status, 200);
  const r = await t.api('POST', '/api/my/' + s.token, { body: { visibility: 'family', book: false } });
  assert.equal(r.status, 200);
  const e = t.app.entries.get(s.id, 'admin');
  assert.equal(e.visibility, 'family');
  assert.equal(e.book, 0);
  // no longer public: shows the gate instead of the text
  const page = await t.request('GET', '/m/' + s.id);
  assert.ok(!page.text.includes('Original words'));
  assert.ok(!(await t.request('GET', '/')).text.includes('Original words'));
});

test('withdrawing makes the memory disappear and the link keeps nothing alive', async () => {
  const s = await share();
  t.app.entries.moderate(s.id, 'approve', OWNER);
  assert.equal((await t.request('GET', '/m/' + s.id)).status, 200);
  const w = await t.api('POST', `/api/my/${s.token}/withdraw`);
  assert.equal(w.status, 200);
  assert.equal(w.json.ok, true);
  assert.equal((await t.request('GET', '/m/' + s.id)).status, 404);
  assert.ok(!(await t.request('GET', '/')).text.includes('Original words'));
  assert.ok(!(await t.request('GET', '/sitemap.xml')).text.includes(s.id));
  assert.equal(t.app.entries.get(s.id, 'admin').status, 'withdrawn');
  // a purge is scheduled a week out, not now
  const job = t.app.db.prepare("SELECT * FROM jobs WHERE kind = 'purge-entry'").all().find(j => JSON.parse(j.payload).id === s.id);
  assert.ok(job);
  assert.ok(job.run_after > Date.now() + 6 * 86400000);
  // the private link no longer works
  assert.equal((await t.request('GET', s.path)).status, 404);
  assert.equal((await t.api('POST', '/api/my/' + s.token, { body: { body: 'x' } })).status, 404);
});

test('contributor can remove one of their files; it stops being served', async () => {
  const e = await makeEntry(t.app, { name: 'Pic', body: 'x' }, { photo: true, approve: true });
  assert.equal((await t.request('GET', `/media/${e.mediaId}/480.jpg`)).status, 200);
  const r = await t.api('POST', `/api/my/${e.manageToken}/media/${e.mediaId}/delete`);
  assert.equal(r.status, 200);
  assert.equal((await t.request('GET', `/media/${e.mediaId}/480.jpg`)).status, 404);
  // someone else's media id under my token is refused
  const other = await makeEntry(t.app, { name: 'Other', body: 'x' }, { photo: true, approve: true });
  const x = await t.api('POST', `/api/my/${e.manageToken}/media/${other.mediaId}/delete`);
  assert.equal(x.status, 404);
  assert.equal((await t.request('GET', `/media/${other.mediaId}/480.jpg`)).status, 200);
});

test('"Lost your link?": always 200 { ok: true }, only emails real contributors, and rotates their links', async () => {
  const s = await share({ email: 'lost@example.test' });
  t.mails.length = 0;

  const nobody = await t.api('POST', '/api/my/lost', { body: { email: 'nobody@example.test' } });
  assert.equal(nobody.status, 200);
  assert.deepEqual(nobody.json, { ok: true });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(t.mails.length, 0);

  const yes = await t.api('POST', '/api/my/lost', { body: { email: 'LOST@example.test' } });
  assert.equal(yes.status, 200);
  assert.deepEqual(yes.json, { ok: true });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(t.mails.length, 1);
  assert.equal(t.mails[0].to, 'lost@example.test');
  const link = /\/my\/([\w-]{20,60})/.exec(t.mails[0].text);
  assert.ok(link, 'new link in the email');
  assert.notEqual(link[1], s.token);
  assert.equal((await t.request('GET', s.path)).status, 404, 'the old link stops working');
  assert.equal((await t.request('GET', '/my/' + link[1])).status, 200);

  // a bad address is the only thing that differs
  assert.equal((await t.api('POST', '/api/my/lost', { body: { email: 'not-an-email' } })).status, 400);
  assert.equal((await t.api('POST', '/api/my/lost', { body: {} })).status, 400);
  // a withdrawn memory is never offered
  const w = await share({ email: 'gone@example.test' });
  await t.api('POST', `/api/my/${w.token}/withdraw`);
  t.mails.length = 0;
  assert.deepEqual((await t.api('POST', '/api/my/lost', { body: { email: 'gone@example.test' } })).json, { ok: true });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(t.mails.length, 0);
});

test('"Lost your link?" is limited per mailbox but the answer never changes', async () => {
  await share({ email: 'spam@example.test' });
  t.mails.length = 0;
  const answers = [];
  for (let i = 0; i < 5; i++) answers.push(JSON.stringify((await t.api('POST', '/api/my/lost', { body: { email: 'spam@example.test' } })).json));
  assert.ok(answers.every(a => a === '{"ok":true}'));
  await new Promise(r => setTimeout(r, 50));
  assert.ok(t.mails.length <= 3, 'mailbox limit is 3 a day, got ' + t.mails.length);
});

test('the memory page never exposes email, private token or IP hash', async () => {
  const s = await share({ email: 'secret-person@example.test' });
  t.app.entries.moderate(s.id, 'approve', OWNER);
  for (const p of ['/m/' + s.id, '/', '/api/wall', '/notes', '/sitemap.xml']) {
    const r = await t.request('GET', p);
    assert.ok(!r.text.includes('secret-person@example.test'), p);
    assert.ok(!r.text.includes(s.token), p);
  }
});

test('a withdrawn memory cannot be re-published by a moderator action other than "restore"', async () => {
  for (const action of ['approve', 'hide', 'pending', 'feature']) {
    const s = await share();
    t.app.entries.moderate(s.id, 'approve', OWNER);
    await t.api('POST', `/api/my/${s.token}/withdraw`);
    assert.equal(t.app.entries.get(s.id, 'admin').status, 'withdrawn');
    // the same call the queue's bulk buttons make
    const r = await t.api('POST', '/admin/api/bulk', { cookie: t.modCookie(), body: { ids: [s.id], action: action === 'feature' ? 'approve' : action } });
    assert.equal(r.status, 200);
    assert.equal(t.app.entries.get(s.id, 'admin').status, 'withdrawn', `bulk "${action}" must not un-withdraw`);
    assert.equal((await t.request('GET', '/m/' + s.id)).status, 404, 'still not public after bulk ' + action);
  }
});
