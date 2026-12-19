'use strict';
// The first visit, and the words that depend on who the site is for.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { boot, makeEntry, OWNER } = require('./helpers');
const { words } = require('../lib/words');

test('until setup is done, visitors see "being set up" and moderators land on the setup page', async () => {
  const t = await boot({ fresh: true });
  try {
    for (const p of ['/', '/share', '/about', '/notes', '/family', '/my', '/m/7KQ4M2X']) {
      const r = await t.request('GET', p);
      assert.equal(r.status, 200, p);
      assert.match(r.text, /This memorial is being set up/, p);
      assert.match(r.text, /name="robots" content="noindex/, p);
    }
    assert.equal((await t.request('GET', '/admin/login')).status, 200, 'signing in works');
    assert.equal((await t.request('GET', '/healthz')).status, 200);
    assert.equal((await t.request('GET', '/admin/setup')).status, 302, 'not for visitors');

    const cookie = t.modCookie();
    const r = await t.request('GET', '/admin', { cookie });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), '/admin/setup');
    const page = (await t.request('GET', '/admin/setup', { cookie })).text;
    assert.match(page, /Who is this for\?/);
    for (const f of ['display_name', 'full_name', 'short_name', 'pronouns', 'born', 'died']) assert.match(page, new RegExp('name="' + f + '"'));

    assert.equal((await t.api('POST', '/admin/api/settings', { cookie, body: { setup_done: '1' } })).status, 400, 'a name is needed');
    assert.equal((await t.api('POST', '/admin/api/settings', { cookie, body: { display_name: '', setup_done: '1' } })).status, 400);
    assert.equal(t.app.settings.get('setup_done'), false);

    const ok = await t.api('POST', '/admin/api/settings', { cookie, body: { setup_done: '1', display_name: 'Walter Finch', pronouns: 'he', full_name: '', short_name: 'Walt', born: '', died: '2025-06-01' } });
    assert.equal(ok.status, 200);
    const home = (await t.request('GET', '/')).text;
    assert.match(home, /<h1 class="hero__name">Walter Finch<\/h1>/);
    assert.match(home, /Walt meant a great deal to a lot of us/);
    assert.match(home, /a book for his family and for everyone who loved him/);
    assert.doesNotMatch(home, /hero__tagline/, 'an empty line is left out');
    assert.equal((await t.request('GET', '/admin/setup', { cookie })).headers.get('location'), '/admin/settings');
    const manifest = JSON.parse((await t.request('GET', '/manifest.webmanifest')).text);
    assert.equal(manifest.name, 'Remembering Walter Finch');
  } finally { await t.close(); }
});

test('pronouns: every set fills every word, and no page shows a brace', async () => {
  assert.equal(words({ name: 'Ada B', pronouns: 'they' }).fill('{They} {was} {their} own. {first}, {name}, {Them}. {nope}'), 'They were their own. Ada, Ada B, Them. {nope}');
  for (const [pronouns, own] of [['she', 'her'], ['he', 'his'], ['they', 'their']]) {
    const t = await boot();
    try {
      t.app.settings.set('pronouns', pronouns);
      const cookie = t.modCookie();
      const e = await makeEntry(t.app, { prompt: 'now', relationship: 'student', book: true }, { approve: true });
      for (const p of ['/', '/share', '/about', '/notes', '/family', '/m/' + e.id, '/my/' + e.manageToken, '/admin', '/admin/settings', '/admin/exports', '/admin/people', '/admin/e/' + e.id, '/admin/book', '/admin/book/cover?pages=100', '/admin/book/arrange']) {
        const r = await t.request('GET', p, { cookie });
        assert.equal(r.status, 200, p);
        assert.doesNotMatch(r.text, /\{(first|name|they|them|their|was)\}/i, p + ' has an unfilled word');
        assert.doesNotMatch(r.text, />undefined<|\[object Object\]/, p);
      }
      assert.match((await t.request('GET', '/share')).text, new RegExp('Only ' + own + ' family will see it'));
    } finally { await t.close(); }
  }
});

test('default text follows the name; text someone saved stays exactly as written', async () => {
  const t = await boot();
  try {
    const s = t.app.settings;
    assert.equal(s.get('book_closing'), 'Thank you, Nell.');
    s.set('display_name', 'Rosa Vale');
    assert.equal(s.get('book_closing'), 'Thank you, Rosa.');
    s.set('book_closing', 'Goodnight, {first}.');
    assert.equal(s.get('book_closing'), 'Goodnight, {first}.');
    assert.equal(s.nameAndDates(), 'Rosa Vale (Eleanor Hartwood, 1948 – 2024)');
    s.set('full_name', 'Rosa Vale');
    assert.equal(s.nameAndDates(), 'Rosa Vale (1948 – 2024)', 'the same name is not said twice');
    assert.equal(s.fileBase(), 'rosa-vale');
  } finally { await t.close(); }
});

test('the relationship choices can be changed, and memories keep one that was removed', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    const s = t.app.settings;
    const kept = await makeEntry(t.app, { name: 'Wren', relationship: 'neighbor' }, { approve: true });
    const r = await t.api('POST', '/admin/api/settings', { cookie, body: { relationships: [
      { key: 'friend', label: 'A dear friend', short: 'friend' }, { label: 'Sang in the choir', short: 'choir' }, { label: 'Sang in the choir', short: '' }, { key: 'other', label: 'Sneaky', short: '' }, { label: '  ' }
    ] } });
    assert.equal(r.status, 200);
    assert.deepEqual(s.relationships().map(x => x.key), ['friend', 'sang-in-the-choir', 'sang-in-the-choir-2', 'sneaky', 'other']);
    const share = (await t.request('GET', '/share')).text;
    assert.match(share, /<option value="sang-in-the-choir">Sang in the choir<\/option>/);
    assert.doesNotMatch(share, /value="neighbor"/, 'a removed choice is not offered');
    assert.match((await t.request('GET', '/m/' + kept.id)).text, /Wren<\/span><span class="by__rel">, neighbor/, 'but a memory that has it keeps it');
    await assert.rejects(makeEntry(t.app, { relationship: 'neighbor' }), /how you knew Nell/);
    assert.equal((await makeEntry(t.app, { relationship: 'sang-in-the-choir' })).entry.relationship, 'sang-in-the-choir');
    assert.match((await t.request('GET', '/admin/e/' + kept.id, { cookie })).text, /<option value="neighbor" selected>/, 'the editor still has it for this memory');
  } finally { await t.close(); }
});

test('suggested places are one to a line, and the years go back to the year of birth', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    assert.doesNotMatch((await t.request('GET', '/share')).text, /<datalist/);
    await t.api('POST', '/admin/api/settings', { cookie, body: { places: 'The hall\n\n  The allotments \nThe hall' } });
    assert.deepEqual(t.app.settings.get('places'), ['The hall', 'The allotments']);
    const share = (await t.request('GET', '/share')).text;
    assert.match(share, /<datalist id="places"><option value="The hall"><option value="The allotments"><\/datalist>/);
    assert.match(share, /<option>1948<\/option>/);
    assert.doesNotMatch(share, /<option>1947<\/option>/);
  } finally { await t.close(); }
});

test('an empty advice title takes the page out of the menu', async () => {
  const t = await boot();
  try {
    assert.match((await t.request('GET', '/')).text, /href="\/notes">Nell&#39;s advice</);
    await t.api('POST', '/admin/api/settings', { cookie: t.modCookie(), body: { notes_title: '' } });
    assert.doesNotMatch((await t.request('GET', '/')).text, /href="\/notes"/);
    assert.equal((await t.request('GET', '/notes')).status, 200);
  } finally { await t.close(); }
});

test('every alert choice on the People page is one the server keeps', async () => {
  const t = await boot();
  try {
    const cookie = t.modCookie();
    const choices = [...(await t.request('GET', '/admin/people', { cookie })).text.matchAll(/name="alerts" value="(\w+)"/g)].map(m => m[1]);
    assert.equal(choices.length, 4);
    for (const c of choices) {
      await t.api('POST', '/admin/api/me', { cookie, body: { alerts: c, name: 'Olive' } });
      assert.equal(t.app.auth.member(OWNER).alerts, c);
    }
  } finally { await t.close(); }
});

test('daily alerts come once a day, hourly ones each hour', async () => {
  let clock = Date.parse('2030-01-01T00:00:00Z');
  const t = await boot({ now: () => clock });
  try {
    const count = () => t.mails.filter(m => m.to === OWNER).length;
    const round = async () => { clock += 1000; await makeEntry(t.app, {}); clock += 2 * 3600000; await t.app.ops.digests(); };
    t.app.auth.setPrefs(OWNER, { alerts: 'daily' });
    await t.app.ops.digests();
    await round();
    assert.equal(count(), 0, 'two hours later: not yet');
    clock += 24 * 3600000;
    await t.app.ops.digests();
    assert.equal(count(), 1);
    t.app.auth.setPrefs(OWNER, { alerts: 'digest' });
    await round();
    assert.equal(count(), 2);
  } finally { await t.close(); }
});

test('with no MAIL_FROM, mail comes from the site\'s name, cleaned for a header', async () => {
  const sent = [];
  const mail = require('../lib/mail')({ env: { MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'mg.example.test' }, prod: true, siteName: () => 'Remembering "Nell" <x@y>, \r\nBcc: z',
    fetch: async (url, init) => { sent.push(new URLSearchParams(init.body).get('from')); return new Response('{}', { status: 200 }); } });
  assert.equal((await mail.sendMail({ to: 'a@example.test', subject: 's', text: 't' })).ok, true);
  assert.equal(sent[0], 'Remembering Nell x y Bcc z <memorial@mg.example.test>');
});

test('a brand-new site makes its first backup without an alarm about having none', async () => {
  const t = await boot({ fresh: true });
  try {
    t.app.ops.firstRound();
    assert.equal(t.app.ops.health().backup.stale, false);
    assert.equal(t.mails.filter(m => /Backups have stopped/.test(m.subject)).length, 0);
  } finally { await t.close(); }
});

test('scripts/sign-in-link.js signs an owner in, and leaves the running server\'s jobs alone', async () => {
  const t = await boot({ fresh: true });
  try {
    t.app.db.prepare("INSERT INTO jobs (lane, kind, payload, status, run_after, created_at, updated_at) VALUES ('video', 'x', '{}', 'running', 0, 1, 1)").run();
    const run = (...args) => new Promise(resolve => execFile(process.execPath, [path.join(__dirname, '../scripts/sign-in-link.js'), ...args],
      { env: Object.assign({}, process.env, { NODE_ENV: 'production', DATA_DIR: t.app.dataDir, ADMIN_EMAILS: OWNER, PUBLIC_URL: 'https://memorial.example.org/', SESSION_SECRET: '' }) },
      (e, stdout, stderr) => resolve({ code: e ? e.code : 0, stdout, stderr })));
    const ok = await run();
    assert.equal(ok.code, 0, ok.stderr);
    const raw = decodeURIComponent(/https:\/\/memorial\.example\.org\/auth\/verify\?t=(\S+)/.exec(ok.stdout)[1]);
    assert.equal(t.app.auth.peekLink(raw).email, OWNER);
    assert.equal(t.app.db.prepare("SELECT status FROM jobs WHERE kind = 'x'").get().status, 'running');
    const no = await run('stranger@example.test');
    assert.equal(no.code, 1);
    assert.match(no.stderr, /isn't an owner/);
  } finally { await t.close(); }
});
