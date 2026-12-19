'use strict';
// The book's settings (Settings → The book), the preview's options (Exports → Preview), and the site name.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot, makeEntry } = require('./helpers');

const order = book => [...book.matchAll(/<div class="memory__body"><p>(ORDER-[\w-]+)<\/p>/g)].map(m => m[1]);

test('an empty book says so, and has no empty contents page or index', async () => {
  const t = await boot();
  try {
    const book = (await t.request('GET', '/admin/book', { cookie: t.modCookie() })).text;
    assert.match(book, /No public memories are in the book yet\./);
    assert.doesNotMatch(book, /<h2>Contents<\/h2>/);
    assert.doesNotMatch(book, /The people in this book/);
    assert.doesNotMatch(book, /0 memories from 0 people/);
  } finally { await t.close(); }
});

test('the copyright note, last line, portrait and running head come from Settings', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    await makeEntry(t.app, { body: 'For the book.', book: true }, { approve: true });
    let book = (await t.request('GET', '/admin/book', { cookie })).text;
    assert.match(book, /Made by friends and family/);
    assert.match(book, /<p>Thank you, Nell\.<\/p>/);
    assert.match(book, /@top-left \{ content: "Nell Hartwood";/, 'left-hand running head is the title');
    assert.match(book, /1 memory from 1 person\./);

    const r = await t.api('POST', '/admin/api/settings', { cookie, body: {
      book_title: 'The Choir "Nell" </style>', book_imprint: 'Printed for the family. ISBN 978-0-00-000000-0', book_closing: '', book_portrait: false, book_order: 'nonsense'
    } });
    assert.equal(r.status, 200);
    assert.equal(t.app.settings.get('book_order'), 'featured', 'an unknown order falls back');
    book = (await t.request('GET', '/admin/book', { cookie })).text;
    assert.match(book, /ISBN 978-0-00-000000-0/);
    assert.doesNotMatch(book, /Made by friends/);
    assert.doesNotMatch(book, /Thank you, Nell/, 'an empty last line is left out');
    assert.doesNotMatch(book, /class="frontispiece"/);
    assert.match(book, /content: "The Choir \\000022Nell\\000022 \\00003c\/style\\00003e";/, 'the title is escaped inside the page style');
    assert.equal(book.match(/<\/style>/g).length, 1, 'the title cannot close the style element');

    const settingsPage = (await t.request('GET', '/admin/settings', { cookie })).text;
    assert.match(settingsPage, /name="book_imprint"/);
    assert.match(settingsPage, /<option value="featured" selected>/);
    assert.doesNotMatch(settingsPage, /name="book_portrait" value="1" checked/);
    assert.match(settingsPage, /name="site_name"/);
  } finally { await t.close(); }
});

test('memories inside a chapter follow the order chosen in Settings, in the book and the ebook', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    const old = await makeEntry(t.app, { body: 'ORDER-first-shared', year: '2019', book: true }, { approve: true });
    const mid = await makeEntry(t.app, { body: 'ORDER-second-shared', year: '2016', book: true }, { approve: true });
    const late = await makeEntry(t.app, { body: 'ORDER-third-shared', book: true }, { approve: true });
    t.app.db.prepare('UPDATE entries SET created_at = ? WHERE id = ?').run(1000, old.id);
    t.app.db.prepare('UPDATE entries SET created_at = ? WHERE id = ?').run(2000, mid.id);
    t.app.db.prepare('UPDATE entries SET created_at = ? WHERE id = ?').run(3000, late.id);
    t.app.db.prepare('UPDATE entries SET featured = 1, rank = 1 WHERE id = ?').run(late.id);
    const get = async () => order((await t.request('GET', '/admin/book', { cookie })).text);

    assert.deepEqual(await get(), ['ORDER-third-shared', 'ORDER-first-shared', 'ORDER-second-shared'], 'featured first');
    await t.api('POST', '/admin/api/settings', { cookie, body: { book_order: 'shared' } });
    assert.deepEqual(await get(), ['ORDER-first-shared', 'ORDER-second-shared', 'ORDER-third-shared']);
    await t.api('POST', '/admin/api/settings', { cookie, body: { book_order: 'year' } });
    assert.deepEqual(await get(), ['ORDER-second-shared', 'ORDER-first-shared', 'ORDER-third-shared'], 'by year, undated last');

    const { bookChapters } = require('../lib/book');
    const ebookOrder = bookChapters(t.app.entries, t.app.settings, 'public').flatMap(c => c.entries.map(e => e.body));
    assert.deepEqual(ebookOrder, ['ORDER-second-shared', 'ORDER-first-shared', 'ORDER-third-shared']);
  } finally { await t.close(); }
});

test('the preview takes larger type and bleed, and the Exports form offers both', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    await makeEntry(t.app, { body: 'For the book.', book: true }, { approve: true });
    const book = (await t.request('GET', '/admin/book?edition=public&trim=lulu&type=large&bleed=1', { cookie })).text;
    assert.match(book, /class="book book--lulu book--large"/);
    assert.match(book, /size: 6\.25in 9\.25in/);
    assert.match(book, /data-label="Public edition · Lulu 6 × 9 in with bleed · larger type"/);
    const exportsPage = (await t.request('GET', '/admin/exports', { cookie })).text;
    assert.match(exportsPage, /name="type" value="large"/);
    assert.match(exportsPage, /name="bleed" value="1"/);
  } finally { await t.close(); }
});

test('the name can\'t be emptied, and an emptied site name goes back to "Remembering …"', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    assert.equal((await t.api('POST', '/admin/api/settings', { cookie, body: { display_name: ' ' } })).status, 400);
    assert.equal(t.app.settings.get('display_name'), 'Nell Hartwood');
    await t.api('POST', '/admin/api/settings', { cookie, body: { site_name: 'For Nell' } });
    assert.match((await t.request('GET', '/about')).text, /<title>[^<]+ · For Nell<\/title>/);
    const r = await t.api('POST', '/admin/api/settings', { cookie, body: { site_name: '  ', full_name: '', hometown: '' } });
    assert.equal(r.status, 200);
    assert.equal(t.app.settings.get('site_name'), 'Remembering Nell Hartwood');
    assert.equal(t.app.settings.get('full_name'), '', 'other boxes can be emptied');
    assert.match((await t.request('GET', '/')).text, /<title>Remembering Nell Hartwood \(1948 – 2024\)<\/title>/);
  } finally { await t.close(); }
});
