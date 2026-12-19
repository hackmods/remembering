/* ==========================================================================
   The preservation package: a BagIt 1.0 bag stored in one or more ZIP
   volumes. It holds every memory of one edition (public or family), archival
   copies of the media with location data removed, an offline viewer that
   needs no server, and the data as JSON, JS and CSV.

   It has to stay readable in 50 years: plain text, plain HTML, standard file
   formats, a sha256 manifest. Nothing here talks to the network.

   Built from the disk, one media item at a time. A bad media file is skipped
   and counted in the README; a failing zip throws.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const createVolumes = require('./zipstream');
const { LOCALE } = require('./locale');

const pad2 = n => String(n).padStart(2, '0');
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
  });
}

function humanBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return (i ? n.toFixed(1) : String(n)) + ' ' + units[i];
}

// JSON that is safe to sit inside a <script> file and in old JS engines.
const jsJson = v => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028]/g, '\\u2028').replace(/[\u2029]/g, '\\u2029');

/* ---------- archival copies ---------- */

function variantsOf(m) {
  try { const v = typeof m.variants === 'string' ? JSON.parse(m.variants) : m.variants; return Array.isArray(v) ? v : []; }
  catch (e) { return []; }
}

module.exports = async function buildArchive({ entries, media, settings, siteUrl, edition, outDir, now, onProgress, csv, folderFor }) {
  now = now || Date.now;
  onProgress = onProgress || (() => {});
  const stamp = now();
  const root = `${settings.fileBase()}-archive-${edition}-${isoDay(stamp)}`;
  const work = path.join(outDir, '.work');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const vol = createVolumes(outDir, root);
  const payload = [];              // { path (inside data/), sha256, bytes }
  const tags = [];                 // bag-level files, for the tag manifest
  let skipped = 0, workN = 0;

  /* --- adding files to the zip, with their hashes --- */
  function addText(rel, text) {
    const buf = Buffer.from(text, 'utf8');
    payload.push({ path: rel, sha256: sha256(buf), bytes: buf.length });
    vol.addBuffer(buf, `${root}/data/${rel}`, true);
  }
  async function addDisk(rel, file) {
    const bytes = fs.statSync(file).size;
    payload.push({ path: rel, sha256: await sha256File(file), bytes });
    vol.addFile(file, `${root}/data/${rel}`, bytes);
  }
  function addTag(name, text) {
    const buf = Buffer.from(text, 'utf8');
    tags.push({ name, sha256: sha256(buf) });
    vol.addBuffer(buf, `${root}/${name}`, true);
  }

  const workFile = ext => path.join(work, `w${++workN}.${ext}`);
  const exists = f => { try { return fs.statSync(f).isFile() && fs.statSync(f).size > 0; } catch (e) { return false; } };
  const variant = (m, v) => { if (!variantsOf(m).includes(v)) return null; const f = media.fileOf(m, v); return exists(f) ? f : null; };
  const ffmpeg = (args) => media.run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 30 * 60 * 1000, heavy: true });

  // Each returns { file, ext } for a stripped copy, or null.
  async function archivalPhoto(m) {
    const orig = media.originalOf(m);
    const ext = String(m.ext || '').toLowerCase();
    const fallback = () => { const f = variant(m, 'print.jpg') || variant(m, '1600.jpg'); return f ? { file: f, ext: 'jpg' } : null; };
    if (!exists(orig)) return fallback();
    if (ext === 'gif') return { file: orig, ext: 'gif' };
    try {
      let src = orig, fmt = 'jpeg', outExt = 'jpg';
      if (['heic', 'heif', 'avif'].includes(ext)) {
        if (!media.tools || !media.tools.heif) return fallback();
        const tmp = workFile('jpg');
        await media.run(media.tools.heif, ['-q', '95', orig, tmp], { timeout: 5 * 60 * 1000, heavy: true });
        const multi = tmp.replace(/\.jpg$/, '-1.jpg');
        src = exists(tmp) ? tmp : exists(multi) ? multi : null;
        if (!src) return fallback();
      } else if (ext === 'png') { fmt = 'png'; outExt = 'png'; }
      else if (ext === 'webp') { fmt = 'webp'; outExt = 'webp'; }
      else if (!['jpg', 'jpeg', 'tif', 'tiff'].includes(ext)) return fallback();
      const out = workFile(outExt);
      let p = sharp(src, { failOn: 'none', limitInputPixels: false }).autoOrient();
      if (m.rotate) p = p.rotate(m.rotate);
      if (fmt === 'jpeg') p = p.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).keepIccProfile();
      else if (fmt === 'png') p = p.png().keepIccProfile();
      else p = p.webp({ quality: 95 }).keepIccProfile();
      await p.toFile(out);
      return exists(out) ? { file: out, ext: outExt } : fallback();
    } catch (e) { return fallback(); }
  }

  // Copies streams without re-encoding and drops metadata and data tracks (the GPS track in iPhone .mov files).
  async function archivalAv(m, isVideo) {
    const orig = media.originalOf(m);
    const ext = String(m.ext || (isVideo ? 'mp4' : 'm4a')).toLowerCase();
    const viewName = isVideo ? 'web.mp4' : 'audio.m4a';
    const fallback = () => { const f = variant(m, viewName); return f ? { file: f, ext: isVideo ? 'mp4' : 'm4a' } : null; };
    if (!(media.tools && media.tools.ffmpeg) || !exists(orig)) return fallback();
    try {
      const out = workFile(ext);
      const maps = isVideo ? ['-map', '0:v', '-map', '0:a?', '-dn', '-map_metadata', '-1', '-map_chapters', '-1'] : ['-map', '0:a', '-map_metadata', '-1'];
      const fast = isVideo && ['mp4', 'mov', 'm4v'].includes(ext) ? ['-movflags', '+faststart'] : [];
      await ffmpeg(['-i', orig, ...maps, '-c', 'copy', ...fast, out]);
      return exists(out) ? { file: out, ext } : fallback();
    } catch (e) { return fallback(); }
  }

  // One media item -> files in the memory's folder. Returns the viewer record or null.
  async function addMedia(e, folder, m, n) {
    const nn = pad2(n);
    const label = m.kind === 'audio' ? 'voice' : m.kind;
    const base = `memories/${folder}/${nn}-${label}`;
    const archival = m.kind === 'photo' ? await archivalPhoto(m) : await archivalAv(m, m.kind === 'video');
    if (!archival) return null;
    const rec = { kind: m.kind, file: `${base}.${archival.ext}`, view: null, poster: null, caption: m.caption || '', alt: m.alt || '', transcript: m.transcript || '', w: m.w || null, h: m.h || null, duration: m.duration || null };
    await addDisk(rec.file, archival.file);
    rec.view = rec.file;
    if (m.kind === 'photo') {
      const v = variant(m, '1600.jpg');
      if (v) { rec.view = `${base}-view.jpg`; await addDisk(rec.view, v); }
    } else if (m.kind === 'video') {
      const v = archival.ext !== 'mp4' && variant(m, 'web.mp4');
      if (v) { rec.view = `${base}-view.mp4`; await addDisk(rec.view, v); }
      const p = variant(m, 'poster-960.jpg');
      if (p) { rec.poster = `${base}-poster.jpg`; await addDisk(rec.poster, p); }
    } else {
      const v = archival.ext !== 'm4a' && variant(m, 'audio.m4a');
      if (v) { rec.view = `${base}-view.m4a`; await addDisk(rec.view, v); }
    }
    if (m.transcript) addText(`memories/${folder}/${nn}-transcript.txt`, m.transcript + '\n');
    return rec;
  }

  function memoryText(e) {
    const where = [e.year && String(e.year), e.place, e.event].filter(Boolean).join(' · ');
    return [
      `${e.name} (${settings.relationship(e.relationship).label})`,
      `Prompt: ${settings.prompt(e.prompt).label}`,
      `Chapter: ${entries.chapterTitle(e.chapter || e.prompt)}`,
      e.title ? `Title: ${e.title}` : null,
      where ? `About: ${where}` : null,
      e.link_url ? `Link: ${e.link_url}` : null,
      `Shared: ${isoDay(e.created_at)}`,
      '', e.body || '', ''
    ].filter(l => l !== null).join('\n');
  }

  let result;
  try {
    const list = (entries.archiveEntries(edition) || []).map(e => Object.assign({}, e, {
      media: (e.media || []).filter(m => m.status === 'ready' && !m.hidden).sort((a, b) => (a.position || 0) - (b.position || 0))
    }));
    const total = list.reduce((n, e) => n + e.media.length, 0);
    let done = 0;
    onProgress({ done, total });

    const memories = [];
    for (const e of list) {
      const folder = folderFor(e);
      const files = [];
      let n = 0;
      for (const m of e.media) {
        n++;
        let rec = null;
        try { rec = await addMedia(e, folder, m, n); } catch (err) { rec = null; }
        if (rec) files.push(rec); else skipped++;
        onProgress({ done: ++done, total });
      }
      addText(`memories/${folder}/memory.txt`, memoryText(e));
      memories.push({
        id: e.id, name: e.name, relationship: settings.relationship(e.relationship).label, prompt: settings.prompt(e.prompt).label,
        chapter: e.chapter || e.prompt, chapter_title: entries.chapterTitle(e.chapter || e.prompt), title: e.title || '', body: e.body || '',
        year: e.year || null, place: e.place || '', event: e.event || '', link: e.link_url || '',
        date: new Date(e.created_at).toISOString(), visibility: e.visibility, in_book: !!e.book,
        folder: `memories/${folder}`, files
      });
    }

    // The book, when one has been uploaded.
    const bookId = settings.get('book_pdf_media');
    if (bookId) {
      try {
        const b = media.get(bookId);
        if (b && b.status === 'ready' && exists(media.originalOf(b))) await addDisk(`book/${settings.fileBase()}-book.pdf`, media.originalOf(b));
      } catch (err) { skipped++; }
    }

    const data = {
      generated: new Date(stamp).toISOString(), edition,
      site: {
        name: settings.get('site_name'), display_name: settings.words().name, full_name: settings.fullName(),
        born: settings.get('born'), died: settings.get('died'), hometown: settings.get('hometown'), tagline: settings.get('tagline'),
        years: settings.years(), url: siteUrl(), about_text: settings.get('about_md') || '',
        timeline: settings.get('timeline') || [], elsewhere: settings.get('elsewhere') || []
      },
      chapters: (entries.chapters() || []).map(c => ({ key: c.key, title: c.title })),
      memories
    };

    addText('README.txt', readme(data, skipped, settings.words()));
    addText('index.html', VIEWER_HTML.replace('<html lang="en">', `<html lang="${LOCALE}">`));
    addText('entries.js', `window.ARCHIVE = ${jsJson(data)};\n`);
    addText('entries.json', JSON.stringify(data, null, 2) + '\n');
    addText('entries.csv', csv(list, { private: false }));

    // The bag's own files, last: the manifests cover everything above.
    const bytes = payload.reduce((n, p) => n + p.bytes, 0);
    addTag('bagit.txt', 'BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n');
    addTag('bag-info.txt', [
      `Source-Organization: ${settings.get('site_name')}`,
      `Bagging-Date: ${isoDay(stamp)}`,
      `External-Description: Memories of ${settings.nameAndDates()}, ${edition} edition, with an offline viewer.`,
      `External-Identifier: ${root}`,
      `Payload-Oxum: ${bytes}.${payload.length}`,
      `Bag-Size: ${humanBytes(bytes)}`,
      'Bag-Software-Agent: remembering',
      `Edition: ${edition}`, ''
    ].join('\n'));
    addTag('manifest-sha256.txt', payload.map(p => `${p.sha256}  data/${p.path}`).join('\n') + '\n');
    const tagLines = tags.slice(0, 3).map(t => `${t.sha256}  ${t.name}`).join('\n') + '\n';
    const tagBuf = Buffer.from(tagLines, 'utf8');
    vol.addBuffer(tagBuf, `${root}/tagmanifest-sha256.txt`, true);

    result = await vol.end();
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return result;
};

/* ---------- README ---------- */

function readme(data, skipped, w) {
  const s = data.site;
  const family = data.edition === 'family';
  return [
    `${s.name}: preservation package (${data.edition} edition)`,
    `${s.display_name}${s.full_name ? ' (' + s.full_name + ')' : ''}, ${s.years || ''}`,
    `Made ${data.generated.slice(0, 10)} from ${s.url || 'the memorial site'}`,
    '',
    'WHAT THIS IS',
    `A copy of the ${data.memories.length} memories shared for ${w.first}, with their photos, videos and voice memos,`,
    'kept in plain, standard formats so it can be opened with no server and no internet,',
    'now and decades from now.',
    '',
    'HOW TO OPEN IT',
    '1. If this came in several parts (-part1.zip, -part2.zip ...), unzip EVERY part into the SAME folder.',
    '2. Open data/index.html in any web browser. Double-clicking it is enough.',
    '3. No browser? Every memory is also a plain text file: data/memories/<folder>/memory.txt.',
    '   The whole collection is in data/entries.csv (opens in any spreadsheet) and data/entries.json.',
    '',
    'EDITION',
    family
      ? 'This is the FAMILY edition. It includes memories that were shared only with the family. Keep it private.'
      : 'This is the PUBLIC edition. It holds only the memories that are shown publicly on the site.',
    '',
    'CHECKING THAT NOTHING HAS CHANGED',
    'This folder is a BagIt 1.0 bag (a standard for archives). manifest-sha256.txt lists a sha256 checksum',
    'for every file under data/. Any BagIt tool can verify it, or run sha256sum -c manifest-sha256.txt',
    'from this folder. tagmanifest-sha256.txt covers the bag files themselves.',
    '',
    'LOCATION DATA',
    'Photos, videos and audio here are copies with location data (GPS) and other embedded metadata removed.',
    'The original uploads, exactly as people sent them, are kept separately by the site owner.',
    '',
    skipped ? `${skipped} files could not be included.` : 'All files were included.',
    ''
  ].join('\n');
}

/* ---------- the offline viewer ---------- */
// One file, inline CSS and JS, no network. Data comes from entries.js (file:// pages can't fetch JSON).
// Everything from the data is put on the page with textContent, never innerHTML.

const VIEWER_HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Memories</title>
<style>
:root { --bg:#f1e7d6; --card:#fbf5e9; --ink:#2a1a16; --soft:#6b564d; --red:#b3261e; --head:#24100f; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif; }
a { color:var(--red); }
:focus-visible { outline:3px solid #1a5fb4; outline-offset:2px; }
header.top { background:var(--head); color:#f6ead8; padding:2rem 1rem 1.5rem; text-align:center; }
header.top h1 { margin:0; font:normal 3rem/1.1 Georgia,"Iowan Old Style",serif; letter-spacing:.02em; }
header.top p { margin:.4rem 0 0; color:#d9c4a8; }
nav.tabs { display:flex; gap:.5rem; justify-content:center; padding:.75rem; background:#35201c; }
nav.tabs a { color:#f6ead8; text-decoration:none; padding:.3rem .9rem; border-radius:99px; }
nav.tabs a[aria-current="page"] { background:var(--red); }
main { max-width:68rem; margin:0 auto; padding:1.25rem 1rem 3rem; }
.tools { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; margin-bottom:1rem; }
.tools input[type=search] { flex:1 1 14rem; padding:.55rem .8rem; font:inherit; border:1px solid #c9b79b; border-radius:8px; background:#fffdf8; }
.chips { display:flex; flex-wrap:wrap; gap:.4rem; }
.chip { font:inherit; padding:.3rem .8rem; border:1px solid #c9b79b; border-radius:99px; background:#fffdf8; color:var(--ink); cursor:pointer; }
.chip[aria-pressed="true"] { background:var(--red); border-color:var(--red); color:#fff; }
.count { color:var(--soft); margin:.25rem 0 1rem; }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(17rem,1fr)); gap:1rem; }
.card { display:block; background:var(--card); border-top:4px solid var(--red); border-radius:4px; padding:1rem; color:inherit; text-decoration:none; box-shadow:0 1px 3px rgba(60,30,10,.2); }
.card:hover { box-shadow:0 3px 8px rgba(60,30,10,.3); }
.card .ex { font:1.05rem/1.5 Georgia,"Iowan Old Style",serif; margin:0 0 .75rem; }
.card .by { font-weight:600; margin:0; }
.card .rel { color:var(--soft); font-size:.9rem; margin:0; }
.card .icons { color:var(--soft); font-size:.85rem; margin-top:.4rem; }
article.full { background:var(--card); border-top:4px solid var(--red); border-radius:4px; padding:1.5rem; max-width:46rem; margin:0 auto; }
article.full h2 { font:normal 1.8rem/1.2 Georgia,serif; margin:.25rem 0 .5rem; }
article.full .meta { color:var(--soft); margin:0 0 1rem; }
article.full .text p { font:1.15rem/1.65 Georgia,"Iowan Old Style",serif; margin:0 0 1em; }
figure { margin:1rem 0; }
figure img, figure video { max-width:100%; height:auto; border-radius:4px; background:#000; }
figure audio { width:100%; }
figcaption { color:var(--soft); font-size:.95rem; margin-top:.3rem; }
details.tr { margin-top:.4rem; } details.tr p { white-space:pre-wrap; font-family:Georgia,serif; }
.back { display:inline-block; margin-bottom:1rem; }
.about p, .about pre { font:1.05rem/1.6 Georgia,serif; }
.about pre { white-space:pre-wrap; margin:0 0 1rem; }
dl.tl dt { font-weight:700; color:var(--red); } dl.tl dd { margin:0 0 .6rem 0; }
.empty { padding:2rem; text-align:center; color:var(--soft); }
</style>
</head>
<body>
<header class="top">
  <h1 id="name">Memories</h1>
  <p id="sub"></p>
</header>
<nav class="tabs" aria-label="Sections">
  <a href="#/" id="tab-memories">Memories</a>
  <a href="#/about" id="tab-about">About</a>
</nav>
<main id="main" tabindex="-1"></main>
<noscript><p style="padding:1rem">This viewer needs JavaScript. The memories are also plain text files in the memories folder, and in entries.csv.</p></noscript>
<script src="entries.js"></script>
<script>
(function () {
  'use strict';
  var A = window.ARCHIVE;
  var main = document.getElementById('main');
  var state = { chapter: '', q: '' };

  // Small DOM helper: el('p', {class:'x', text:'...'}, [children])
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    for (var k in (attrs || {})) {
      if (k === 'text') n.textContent = attrs[k];
      else if (attrs[k] !== null && attrs[k] !== undefined) n.setAttribute(k, attrs[k]);
    }
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }
  function url(p) { return p.split('/').map(encodeURIComponent).join('/'); }
  function clear() { while (main.firstChild) main.removeChild(main.firstChild); }

  if (!A) {
    main.appendChild(el('p', { class: 'empty', text: 'entries.js was not found next to this page. Unzip every part into the same folder.' }));
    return;
  }

  var site = A.site || {};
  document.getElementById('sub').textContent = (site.full_name ? site.full_name + ' · ' : '') + (site.years || '');
  if (site.display_name) document.getElementById('name').textContent = site.display_name;
  document.title = (site.name ? site.name + ': ' : '') + 'memories';

  function excerpt(t) {
    t = (t || '').replace(/\s+/g, ' ').trim();
    return t.length > 220 ? t.slice(0, 217).replace(/\s+\S*$/, '') + '…' : t;
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  function matches(m) {
    if (state.chapter && m.chapter !== state.chapter) return false;
    var q = state.q.trim().toLowerCase();
    if (!q) return true;
    return (m.name + ' ' + (m.title || '') + ' ' + (m.body || '') + ' ' + (m.place || '') + ' ' + (m.event || '')).toLowerCase().indexOf(q) !== -1;
  }

  function setTab(name) {
    ['memories', 'about'].forEach(function (t) {
      var a = document.getElementById('tab-' + t);
      if (t === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }

  /* ---- list ---- */
  function renderList() {
    setTab('memories');
    clear();
    var tools = el('div', { class: 'tools' });
    var search = el('input', { type: 'search', placeholder: 'Search names and memories', 'aria-label': 'Search memories' });
    search.value = state.q;
    tools.appendChild(search);
    main.appendChild(tools);

    var chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Chapters' });
    function chip(label, key) {
      var b = el('button', { type: 'button', class: 'chip', 'aria-pressed': state.chapter === key ? 'true' : 'false', text: label });
      b.addEventListener('click', function () { state.chapter = key; renderList(); });
      chips.appendChild(b);
    }
    chip('All', '');
    (A.chapters || []).forEach(function (c) { chip(c.title, c.key); });
    main.appendChild(chips);

    var count = el('p', { class: 'count', 'aria-live': 'polite' });
    var grid = el('div', { class: 'grid' });
    main.appendChild(count);
    main.appendChild(grid);

    function fill() {
      while (grid.firstChild) grid.removeChild(grid.firstChild);
      var shown = A.memories.filter(matches);
      count.textContent = plural(shown.length, 'memory').replace('memorys', 'memories') + (shown.length === A.memories.length ? '' : ' of ' + A.memories.length);
      if (!shown.length) grid.appendChild(el('p', { class: 'empty', text: 'Nothing matches that search.' }));
      shown.forEach(function (m) {
        var photos = m.files.filter(function (f) { return f.kind === 'photo'; }).length;
        var vids = m.files.filter(function (f) { return f.kind === 'video'; }).length;
        var voice = m.files.filter(function (f) { return f.kind === 'audio'; }).length;
        var bits = [];
        if (photos) bits.push(plural(photos, 'photo'));
        if (vids) bits.push(plural(vids, 'video'));
        if (voice) bits.push(plural(voice, 'voice memo'));
        grid.appendChild(el('a', { class: 'card', href: '#/m/' + encodeURIComponent(m.id) }, [
          el('p', { class: 'ex', text: m.title || excerpt(m.body) }),
          el('p', { class: 'by', text: m.name }),
          el('p', { class: 'rel', text: m.relationship }),
          bits.length ? el('div', { class: 'icons', text: bits.join(' · ') }) : null
        ]));
      });
    }
    search.addEventListener('input', function () { state.q = search.value; fill(); });
    fill();
  }

  /* ---- one memory ---- */
  function renderMemory(id) {
    setTab('memories');
    clear();
    var m = A.memories.filter(function (x) { return String(x.id) === id; })[0];
    main.appendChild(el('a', { class: 'back', href: '#/', text: '← All memories' }));
    if (!m) { main.appendChild(el('p', { class: 'empty', text: 'That memory is not in this archive.' })); return; }
    var art = el('article', { class: 'full' });
    if (m.title) art.appendChild(el('h2', { text: m.title }));
    else art.appendChild(el('h2', { text: m.name }));
    var meta = [m.title ? m.name : null, m.relationship, m.chapter_title, [m.year, m.place, m.event].filter(Boolean).join(' · '), m.date ? m.date.slice(0, 10) : null].filter(Boolean);
    art.appendChild(el('p', { class: 'meta', text: meta.join(' · ') }));
    var text = el('div', { class: 'text' });
    (m.body || '').split(/\n{2,}/).forEach(function (p) {
      if (p.trim()) text.appendChild(el('p', { text: p.trim() }));
    });
    art.appendChild(text);
    m.files.forEach(function (f) {
      var fig = el('figure');
      if (f.kind === 'photo') {
        var img = el('img', { src: url(f.view || f.file), alt: f.alt || f.caption || 'Photo shared with this memory', loading: 'lazy' });
        fig.appendChild(el('a', { href: url(f.file), target: '_blank', rel: 'noopener', title: 'Open the archival copy' }, [img]));
      } else if (f.kind === 'video') {
        var v = el('video', { controls: '', preload: 'metadata', src: url(f.view || f.file) });
        if (f.poster) v.setAttribute('poster', url(f.poster));
        fig.appendChild(v);
      } else {
        fig.appendChild(el('audio', { controls: '', preload: 'metadata', src: url(f.view || f.file), 'aria-label': 'Voice memo' }));
      }
      if (f.caption) fig.appendChild(el('figcaption', { text: f.caption }));
      if (f.transcript) fig.appendChild(el('details', { class: 'tr' }, [el('summary', { text: 'Transcript' }), el('p', { text: f.transcript })]));
      art.appendChild(fig);
    });
    if (m.link) {
      var p = el('p', { class: 'meta' });
      p.appendChild(document.createTextNode('Link: ' + m.link + ' '));
      if (/^https?:\/\//i.test(m.link)) p.appendChild(el('a', { href: m.link, target: '_blank', rel: 'noopener', text: '(open)' }));
      art.appendChild(p);
    }
    main.appendChild(art);
    window.scrollTo(0, 0);
  }

  /* ---- about ---- */
  function renderAbout() {
    setTab('about');
    clear();
    var box = el('section', { class: 'about' });
    box.appendChild(el('h2', { text: 'About ' + (site.display_name || 'this archive') }));
    var facts = [site.full_name, site.born ? 'Born ' + site.born : null, site.died ? 'Died ' + site.died : null, site.hometown].filter(Boolean);
    if (facts.length) box.appendChild(el('p', { text: facts.join(' · ') }));
    if (site.tagline) box.appendChild(el('p', { text: site.tagline }));
    if (site.about_text) box.appendChild(el('pre', { text: site.about_text }));
    if (site.timeline && site.timeline.length) {
      box.appendChild(el('h3', { text: 'Timeline' }));
      var dl = el('dl', { class: 'tl' });
      site.timeline.forEach(function (t) { dl.appendChild(el('dt', { text: String(t.year) })); dl.appendChild(el('dd', { text: t.text })); });
      box.appendChild(dl);
    }
    if (site.elsewhere && site.elsewhere.length) {
      box.appendChild(el('h3', { text: 'Elsewhere' }));
      var ul = el('ul');
      site.elsewhere.forEach(function (x) {
        var li = el('li');
        li.appendChild(document.createTextNode(x.title + (x.by ? ' (' + x.by + ')' : '') + ': ' + x.url + ' '));
        if (/^https?:\/\//i.test(x.url)) li.appendChild(el('a', { href: x.url, target: '_blank', rel: 'noopener', text: '(open)' }));
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    if (site.url) box.appendChild(el('p', { text: 'The memorial site: ' + site.url }));
    main.appendChild(box);
  }

  function route() {
    var h = location.hash.replace(/^#/, '');
    var mm = /^\/m\/(.+)$/.exec(h);
    if (mm) { var id; try { id = decodeURIComponent(mm[1]); } catch (e) { id = mm[1]; } renderMemory(id); }
    else if (h === '/about') renderAbout();
    else renderList();
  }
  window.addEventListener('hashchange', route);
  route();
})();
</script>
</body>
</html>
`;
