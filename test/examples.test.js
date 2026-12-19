'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
const examples = require('../lib/examples');

const count = app => app.db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE ${examples.WHERE}`).get().n;

test('a demo (EXAMPLES=1 and NOINDEX=1) gets a made-up person and the example memories once', async () => {
  const t = await boot({ fresh: true, env: { EXAMPLES: '1', NOINDEX: '1' } });
  try {
    assert.equal(await t.app.seedExamples(), 14);
    assert.equal(count(t.app), 14);
    await t.app.jobs.drain(['fast']);
    const home = (await t.request('GET', '/')).text;
    assert.match(home, /<h1 class="hero__name">Nell Hartwood<\/h1>/);
    const portrait = t.app.settings.get('portrait_media');
    assert.match(home, new RegExp('/media/' + portrait + '/'), 'the drawn portrait shows');
    t.app.uploads.sweep();
    assert.ok(t.app.media.get(portrait), 'the draft sweep leaves the portrait alone');
    assert.match(home, /Marcus T\. \(example\)/);
    assert.doesNotMatch(home, /Gail M\./, 'the family-only example stays off the wall');
    assert.match(home, /<strong>10<\/strong> memories/, '11 approved, one of them family-only');
    assert.match(home, /alt="An upright piano under a window/, 'example photos have alt text');
    assert.match(home, /class="sandbox-note">This is a demo\. Nell is made up/, 'the demo says what it is');
    assert.match((await t.request('GET', '/share')).text, /sandbox-note/);
    const queue = t.app.db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE status = 'pending' AND ${examples.WHERE}`).get().n;
    assert.equal(queue, 3);
    // Removing them on the demo keeps them gone.
    examples.clear({ db: t.app.db, media: t.app.media });
    assert.equal(await t.app.seedExamples(), 0);
    assert.equal(count(t.app), 0);
  } finally { await t.close(); }
});

test('a newer set of examples replaces the old one, files and all', async () => {
  const t = await boot({ env: { EXAMPLES: '1', NOINDEX: '1' } });
  try {
    t.app.db.prepare("INSERT INTO entries (id, name, relationship, prompt, body_original, body, visibility, book, consent_rights, status, created_at, updated_at) VALUES ('OLDSAMP', 'Old One (example)', 'friend', 'first', 'x', 'x', 'public', 1, 1, 'approved', 1, 1)").run();
    t.app.settings.set('examples_version', 0);
    assert.equal(await t.app.seedExamples(), 14);
    assert.equal(t.app.db.prepare("SELECT COUNT(*) AS n FROM entries WHERE id = 'OLDSAMP'").get().n, 0);
    assert.equal(count(t.app), 14);
    assert.equal(t.app.settings.get('examples_version'), examples.VERSION);
  } finally { await t.close(); }
});

test('a site that is already set up keeps its own person', async () => {
  const t = await boot({ env: { EXAMPLES: '1', NOINDEX: '1' } });
  try {
    t.app.settings.set('display_name', 'Walter Finch');
    await t.app.seedExamples();
    assert.equal(t.app.settings.get('display_name'), 'Walter Finch');
    assert.equal(t.app.settings.get('portrait_media'), '');
  } finally { await t.close(); }
});

test('a site without both keys never gets them', async () => {
  for (const env of [{}, { EXAMPLES: '1' }, { NOINDEX: '1' }]) {
    const t = await boot({ env });
    try {
      assert.equal(await t.app.seedExamples(), 0);
      assert.equal(count(t.app), 0);
      assert.doesNotMatch((await t.request('GET', '/')).text, /sandbox-note/);
    } finally { await t.close(); }
  }
});

test('the book: chapters start on the next page unless Settings asks for right-hand pages', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    await require('./helpers').makeEntry(t.app, { body: 'A memory for the book.', book: true }, { approve: true });
    let book = (await t.request('GET', '/admin/book', { cookie })).text;
    assert.doesNotMatch(book, /book--recto/);
    assert.match(book, /class="toc__dots"/, 'the contents page has its dotted rules');
    assert.doesNotMatch(book, /leader\(/);
    assert.equal((await t.api('POST', '/admin/api/settings', { cookie, body: { book_chapters_on_right: true } })).status, 200);
    book = (await t.request('GET', '/admin/book', { cookie })).text;
    assert.match(book, /book--recto/);
    assert.match((await t.request('GET', '/admin/settings', { cookie })).text, /name="book_chapters_on_right" value="1" checked/);
    assert.match((await t.request('GET', '/admin/exports', { cookie })).text, /<form class="stack card-form book-preview" action="\/admin\/book"/);
  } finally { await t.close(); }
});

test('voice memo transcripts go into the book, and the Exports page lists the ones still missing', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    const { makeEntry } = require('./helpers');
    const e = await makeEntry(t.app, { body: 'I recorded this one.', book: true }, { approve: true });
    const id = 'AUDIOTEST000001';
    t.app.db.prepare("INSERT INTO media (id, entry_id, kind, mime, size, sha256, status, created_at) VALUES (?, ?, 'audio', 'audio/mp4', 10, 'x', 'ready', 1)").run(id, e.id);
    let exportsPage = (await t.request('GET', '/admin/exports', { cookie })).text;
    assert.match(exportsPage, /1 voice memo or video in the book has<\/strong>|1 voice memo or video in the book has no transcript/);
    assert.doesNotMatch((await t.request('GET', '/admin/book', { cookie })).text, /class="transcript"/);
    t.app.db.prepare('UPDATE media SET transcript = ? WHERE id = ?').run('She said to sing it again.', id);
    const book = (await t.request('GET', '/admin/book', { cookie })).text;
    assert.match(book, /<p class="transcript__label">From the voice memo<\/p>/);
    assert.match(book, /She said to sing it again\./);
    exportsPage = (await t.request('GET', '/admin/exports', { cookie })).text;
    assert.doesNotMatch(exportsPage, /no transcript yet/);
  } finally { await t.close(); }
});
