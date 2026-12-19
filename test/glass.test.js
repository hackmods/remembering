'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { boot, makeEntry, H } = require('./helpers');
const G = require('../lib/glasses');

let t, startsOn;
before(async () => { t = await boot(); startsOn = t.app.settings.get('glass_enabled'); });
after(async () => { await t.close(); });
beforeEach(() => { H.resetLimits(); t.app.db.prepare("DELETE FROM counters WHERE key = 'glasses'").run(); t.app.settings.set('glass_enabled', true); });

const setCount = n => t.app.db.prepare("INSERT INTO counters (key, value) VALUES ('glasses', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(n);
const homeCount = async () => /data-glass-count>([^<]*)</.exec((await t.request('GET', '/')).text)[1];

test('one glass per visitor: the cookie from the first toast stops a second one counting', async () => {
  const first = await t.api('POST', '/api/glass');
  assert.equal(first.status, 200);
  const set = first.headers.get('set-cookie') || '';
  assert.match(set, new RegExp('^' + G.COOKIE + '=1;'));
  assert.match(set, /HttpOnly/);
  assert.equal(G.count(t.app.db), 1);

  const again = await t.api('POST', '/api/glass', { cookie: G.COOKIE + '=1' });
  assert.equal(again.status, 200);
  assert.equal(again.json.already, true);
  assert.equal(G.count(t.app.db), 1);

  // someone else on the same wifi still counts
  await t.api('POST', '/api/glass');
  assert.equal(G.count(t.app.db), 2);
});

test('the number stays hidden until it reaches ' + G.SHOW_FROM, async () => {
  setCount(G.SHOW_FROM - 2);
  assert.equal(await homeCount(), '');
  assert.equal((await t.api('POST', '/api/glass')).json.count, null);
  const r = await t.api('POST', '/api/glass');
  assert.equal(r.json.count, G.SHOW_FROM);
  assert.equal(await homeCount(), String(G.SHOW_FROM));
});

test('after a toast the home page points people to sharing a memory', async () => {
  const page = (await t.request('GET', '/')).text;
  assert.match(page, /data-glass-nudge role="status"/);
  assert.match(page, /<template data-glass-nudge-text>[^]*href="\/share"[^]*<\/template>/);
});

test('the book counts the glasses on its last page, once there are enough', async () => {
  await makeEntry(t.app, { body: 'For the book.', book: true }, { approve: true });
  const book = async () => (await t.request('GET', '/admin/book', { cookie: t.modCookie() })).text;
  setCount(3);
  assert.doesNotMatch(await book(), /raised a glass/);
  setCount(412);
  assert.match(await book(), /412 people raised a glass to Nell on the site\./);
});

test('it starts switched off: no button, the API refuses, and the book leaves it out', async () => {
  assert.equal(startsOn, false);
  t.app.settings.set('glass_enabled', false);
  setCount(412);
  assert.doesNotMatch((await t.request('GET', '/')).text, /data-glass/);
  const r = await t.api('POST', '/api/glass');
  assert.equal(r.status, 404);
  assert.equal(G.count(t.app.db), 412);
  await makeEntry(t.app, { body: 'For the book, again.', book: true }, { approve: true });
  assert.doesNotMatch((await t.request('GET', '/admin/book', { cookie: t.modCookie() })).text, /raised a glass/);
});

test('a moderator turns it on and off from Settings, which explains what it does', async () => {
  t.app.settings.set('glass_enabled', false);
  const cookie = t.modCookie();
  let page = (await t.request('GET', '/admin/settings', { cookie })).text;
  assert.match(page, /id="glass"/);
  assert.match(page, /Raise a glass to Nell/);
  assert.match(page, /<input type="hidden" name="glass_enabled" value="1">/);
  assert.match(page, /Turn on “Raise a glass”/);

  assert.equal((await t.api('POST', '/admin/api/settings', { cookie, body: { glass_enabled: '1' } })).status, 200);
  assert.equal(t.app.settings.get('glass_enabled'), true);
  assert.match((await t.request('GET', '/')).text, /data-glass/);
  page = (await t.request('GET', '/admin/settings', { cookie })).text;
  assert.match(page, /Turn it off/);

  await t.api('POST', '/admin/api/settings', { cookie, body: { glass_enabled: '0' } });
  assert.equal(t.app.settings.get('glass_enabled'), false);
  assert.doesNotMatch((await t.request('GET', '/')).text, /data-glass/);
});
