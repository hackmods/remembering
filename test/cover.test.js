'use strict';
// The print cover (sizes from the printers' formulas) and arranging the book by hand.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { boot, makeEntry } = require('./helpers');
const { layoutFor } = require('../lib/cover');

const close = (a, b) => Math.abs(a - b) < 1e-6;

test('cover sizes follow the printers: KDP by paper, Lulu by pages ÷ 444 + 0.06, bleed all round', () => {
  const kdp = layoutFor({ trim: 'kdp', pages: '200', paper: 'cream' });
  assert.ok(close(kdp.spine, 0.5));
  assert.ok(close(kdp.width, 0.125 * 2 + 6 * 2 + 0.5) && close(kdp.height, 9.25));
  assert.equal(kdp.spineText, true, '80 pages or more get lettering on the spine');

  const white = layoutFor({ trim: 'kdp', pages: '300', paper: 'white' });
  assert.ok(close(white.spine, 0.6756));

  const lulu = layoutFor({ trim: 'lulu', pages: '100' });
  assert.ok(close(lulu.spine, 100 / 444 + 0.06));
  assert.equal(layoutFor({ trim: 'kdp', pages: '60' }).spineText, false, 'too thin for lettering');

  assert.equal(layoutFor({ trim: 'kdp', pages: '151' }).pages, 152, 'printers count pages in pairs');
  assert.ok(close(layoutFor({ trim: 'kdp', pages: '200', spine: '0.61' }).spine, 0.61), "the printer's calculator wins");
  assert.match(layoutFor({ trim: 'kdp' }).warnings.join(' '), /No page count/);
  assert.match(layoutFor({ trim: 'lulu', pages: '20' }).warnings.join(' '), /Lulu needs at least 32 pages/);
  assert.equal(layoutFor({ trim: 'letter', pages: '200' }).trimKey, 'kdp', 'no cover for home printing: falls back to KDP');
});

test('the cover page: size, back text from Settings, spine, family line; moderators only', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    assert.notEqual((await t.request('GET', '/admin/book/cover?trim=kdp&pages=200')).status, 200, 'not for visitors');
    let page = (await t.request('GET', '/admin/book/cover?trim=kdp&pages=200&paper=cream', { cookie })).text;
    assert.match(page, /@page \{ size: 12\.75in 9\.25in; margin: 0; \}/);
    assert.match(page, /the people who knew Nell Hartwood/, 'the starting back-cover text');
    assert.match(page, /class="spine__text"><span class="spine__title">Nell Hartwood<\/span>/);
    assert.match(page, /<svg class="qr"/);
    assert.match(page, /The printer's barcode goes here/);
    assert.doesNotMatch(page, /Family edition/);

    await t.api('POST', '/admin/api/settings', { cookie, body: { book_back_text: 'Back <b>text</b> for the *cover*.' } });
    page = (await t.request('GET', '/admin/book/cover?trim=lulu&pages=60&edition=family&tone=light', { cookie })).text;
    assert.match(page, /Back &lt;b&gt;text&lt;\/b&gt; for the <em>cover<\/em>\./, 'formatting works, markup is escaped');
    assert.match(page, /class="cover cover--light/);
    assert.match(page, /<p class="back__edition">Family edition<\/p>/);
    assert.doesNotMatch(page, /class="spine__text"/, 'thin books have a plain spine');

    const exportsPage = (await t.request('GET', '/admin/exports', { cookie })).text;
    assert.match(exportsPage, /<form class="stack card-form book-cover" action="\/admin\/book\/cover"/);
    assert.match(exportsPage, /href="\/admin\/book\/arrange"/);
  } finally { await t.close(); }
});

test('arranging by hand: the book follows the saved order, and new memories go at the end', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    const a = await makeEntry(t.app, { name: 'Ann Arrange', body: 'ARR-a', book: true }, { approve: true });
    const b = await makeEntry(t.app, { name: 'Ben Arrange', body: 'ARR-b', book: true }, { approve: true });
    const c = await makeEntry(t.app, { name: 'Cal Arrange', body: 'ARR-c', book: true }, { approve: true });
    const notInBook = await makeEntry(t.app, { name: 'Not Book', body: 'ARR-x', book: false }, { approve: true });
    const order = async () => [...(await t.request('GET', '/admin/book', { cookie })).text.matchAll(/<p>(ARR-\w)<\/p>/g)].map(m => m[1]);

    const arrangePage = (await t.request('GET', '/admin/book/arrange', { cookie })).text;
    assert.match(arrangePage, /Ann Arrange/);
    assert.doesNotMatch(arrangePage, /Not Book/, 'only memories in the book');
    assert.match(arrangePage, /Saving here switches it to your order/);

    assert.notEqual((await t.api('POST', '/admin/api/book-arrange', { body: { ids: [c.id, a.id, b.id] } })).status, 200, 'not for visitors');
    const r = await t.api('POST', '/admin/api/book-arrange', { cookie, body: { ids: [c.id, a.id, b.id, notInBook.id] } });
    assert.equal(r.status, 200);
    assert.equal(r.json.placed, 3, 'a memory outside the book is not placed');
    assert.equal(t.app.settings.get('book_order'), 'hand');
    assert.deepEqual(await order(), ['ARR-c', 'ARR-a', 'ARR-b']);

    await makeEntry(t.app, { name: 'Dee Late', body: 'ARR-d', book: true }, { approve: true });
    assert.deepEqual(await order(), ['ARR-c', 'ARR-a', 'ARR-b', 'ARR-d']);
    assert.match((await t.request('GET', '/admin/book/arrange', { cookie })).text, /The book uses this order now\./);
    assert.match((await t.request('GET', '/admin/settings', { cookie })).text, /<option value="hand" selected>/);
  } finally { await t.close(); }
});
