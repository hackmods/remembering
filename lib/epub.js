/* ==========================================================================
   The ebook: an EPUB 3 of one edition (public or family) of the book.
   Cover, title page, dedication, foreword, a file per chapter, an index of
   contributors and a colophon. Photos are copied in as JPEGs; voice memos
   and videos can't travel in a plain ebook, so they get a link back to the
   memory on the site.

   Built with yazl directly so the zip is exactly what EPUB readers expect:
   `mimetype` first and stored, everything else compressed, fixed timestamps.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const yazl = require('yazl');
const { esc, paragraphs } = require('./html');
const md = require('./md');
const G = require('./glasses');
const { LOCALE } = require('./locale');

const NS = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="' + LOCALE + '" xml:lang="' + LOCALE + '"';

// Characters XML 1.0 forbids; someone's pasted text can carry them.
const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const xml = s => esc(String(s == null ? '' : s).replace(BAD_XML, ''));
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const safeId = s => String(s).replace(/[^A-Za-z0-9_-]/g, '-');

// v5-style uuid from sha1, so the same site and edition always get the same identifier.
function uuidFor(text) {
  const h = crypto.createHash('sha1').update(text).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const exists = f => { try { const s = fs.statSync(f); return s.isFile() && s.size > 0; } catch (e) { return false; } };

// Memory text as XHTML: paragraphs() gives <br>, XML needs <br/>.
const bodyHtml = text => paragraphs(text).toString().replace(/<br>/g, '<br/>');

const CSS = `body { font-family: Georgia, "Iowan Old Style", "Times New Roman", serif; line-height: 1.6; margin: 0; padding: 0 0.5em; }
h1, h2, h3 { font-weight: normal; line-height: 1.25; page-break-after: avoid; }
h1 { font-size: 1.7em; margin: 1.5em 0 1em; text-align: center; }
h2 { font-size: 1.3em; margin: 1.4em 0 0.6em; }
p { margin: 0 0 1em; }
a { color: inherit; }
.center { text-align: center; }
.cover { text-align: center; margin: 0; padding: 0; }
.cover img { max-width: 100%; max-height: 100%; }
.typecover { text-align: center; margin-top: 25%; }
.typecover h1 { font-size: 2.4em; margin-bottom: 0.4em; }
.sub { font-style: italic; font-size: 1.15em; }
.dates { letter-spacing: 0.05em; }
.title-page { text-align: center; margin-top: 18%; }
.dedication { text-align: center; font-style: italic; margin-top: 30%; }
.memory { margin: 0 0 1.5em; }
.memory h2 { margin-top: 0.5em; }
.sig { text-align: right; font-style: italic; margin-top: 0.5em; }
.transcript { margin: 0.8em 0 0; padding-left: 0.9em; border-left: 1px solid #b9b2a6; }
.transcript-label { font-size: 0.75em; letter-spacing: 0.1em; text-transform: uppercase; margin: 0 0 0.3em; }
.transcript p { font-style: italic; }
.media-link { font-size: 0.95em; }
.ornament { text-align: center; margin: 1.5em 0; letter-spacing: 0.5em; }
figure { margin: 1.2em 0; text-align: center; page-break-inside: avoid; break-inside: avoid; }
figure img { max-width: 100%; height: auto; }
figcaption { font-size: 0.9em; font-style: italic; margin-top: 0.3em; }
ul.plain { list-style: none; padding: 0; margin: 0; }
ul.plain li { margin: 0 0 0.6em; }
.small { font-size: 0.9em; }
`;

module.exports = async function buildEpub({ entries, media, settings, siteUrl, edition, outDir, now, glasses }) {
  now = now || Date.now;
  const stamp = now();
  const when = new Date(stamp);
  const mtime = new Date(Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), when.getUTCDate(), 12, 0, 0));
  const site = siteUrl();
  const get = k => { const v = settings.get(k); return v == null ? '' : String(v); };
  const bookTitle = get('book_title') || 'Memories';
  const subtitle = get('book_subtitle');
  const w = settings.words();
  const years = settings.years() || '';
  const hometown = get('hometown');
  const editionLabel = edition === 'family' ? 'Family edition' : 'Public edition';
  const identifier = 'urn:uuid:' + uuidFor(site + edition);

  // The same chapters, in the same order, as the printed book (Settings → The book).
  const chapters = require('./book').bookChapters(entries, settings, edition);

  /* ---------- images ---------- */
  const images = new Map();           // media id -> { id, href, props }
  function addImage(m) {
    if (!m || m.status !== 'ready') return null;
    if (images.has(m.id)) return images.get(m.id);
    const file = media.fileOf(m, '1600.jpg');
    if (!exists(file)) return null;
    const img = { id: 'img-' + safeId(m.id), href: `images/${safeId(m.id)}.jpg`, file, props: '' };
    images.set(m.id, img);
    return img;
  }

  let cover = null;
  const portraitId = get('portrait_media');
  if (portraitId) {
    try { cover = addImage(media.get(portraitId)); } catch (e) { cover = null; }
    if (cover) cover.props = 'cover-image';
  }

  /* ---------- pages ---------- */
  const pages = [];                   // { id, href, title, type, xhtml, toc, landmark }

  function page(id, title, bodyType, bodyHtmlText, extra) {
    const href = id + '.xhtml';
    const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html ${NS}>
<head>
<meta charset="utf-8"/>
<title>${xml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body${bodyType ? ` epub:type="${bodyType}"` : ''}>
${bodyHtmlText}
</body>
</html>
`.replace(BAD_XML, '');
    const p = Object.assign({ id, href, title, xhtml, toc: true }, extra || {});
    pages.push(p);
    return p;
  }

  // Cover
  if (cover) {
    page('cover', 'Cover', 'cover', `<div class="cover"><img src="${cover.href}" alt="${xml(bookTitle)}"/></div>`,
      { toc: false, landmark: 'cover', landmarkLabel: 'Cover' });
  } else {
    page('cover', 'Cover', 'cover', `<div class="typecover">
<h1>${xml(bookTitle)}</h1>
${subtitle ? `<p class="sub">${xml(subtitle)}</p>` : ''}
${years ? `<p class="dates">${xml(years)}</p>` : ''}
</div>`, { toc: false, landmark: 'cover', landmarkLabel: 'Cover' });
  }

  // Title page
  const people = w.name + (settings.fullName() ? ' · ' + settings.fullName() : '');
  page('title', 'Title page', 'titlepage', `<div class="title-page">
<h1>${xml(bookTitle)}</h1>
${subtitle ? `<p class="sub">${xml(subtitle)}</p>` : ''}
<p>${xml(people)}</p>
${years ? `<p class="dates">${xml(years)}</p>` : ''}
${hometown ? `<p>${xml(hometown)}</p>` : ''}
</div>`, { landmark: 'titlepage', landmarkLabel: 'Title page' });

  // Dedication
  const dedication = get('book_dedication').trim();
  if (dedication) {
    page('dedication', 'Dedication', 'dedication', `<div class="dedication">\n${bodyHtml(dedication)}\n</div>`);
  }

  // Foreword
  const foreword = get('book_foreword').trim();
  if (foreword) {
    page('foreword', 'Foreword', 'foreword', `<h1>Foreword</h1>\n${md(foreword, { xhtml: true })}`);
  }

  // Chapters
  const authorChapters = new Map();   // lower-cased name -> { name, refs: Map(chapter index -> first anchor) }
  let memoryCount = 0;
  chapters.forEach((c, ci) => {
    const id = 'chapter-' + (ci + 1);
    const parts = [`<h1>${xml(c.title)}</h1>`];
    c.entries.forEach((e, i) => {
      memoryCount++;
      const anchor = 'm-' + safeId(e.id);
      const key = String(e.name || '').trim().toLowerCase();
      if (key) {
        if (!authorChapters.has(key)) authorChapters.set(key, { name: String(e.name).trim(), refs: new Map() });
        const refs = authorChapters.get(key).refs;
        if (!refs.has(ci)) refs.set(ci, anchor);
      }
      const bits = [];
      if (i > 0) bits.push('<p class="ornament" aria-hidden="true">&#183; &#183; &#183;</p>');
      bits.push(`<section class="memory" id="${anchor}">`);
      if (e.title) bits.push(`<h2>${xml(e.title)}</h2>`);
      const body = bodyHtml(e.body);
      if (body) bits.push(body);

      const ready = (e.media || []).filter(m => m && m.status === 'ready');
      for (const m of ready.filter(m => m.kind === 'photo')) {
        const img = addImage(m);
        if (!img) continue;
        bits.push(`<figure><img src="${img.href}" alt="${xml(m.alt || m.caption || `Photo shared by ${e.name}`)}"/>${m.caption ? `<figcaption>${xml(m.caption)}</figcaption>` : ''}</figure>`);
      }
      for (const m of ready.filter(m => (m.kind === 'audio' || m.kind === 'video') && m.transcript && m.transcript.trim())) {
        bits.push(`<div class="transcript"><p class="transcript-label">${m.kind === 'audio' ? 'From the voice memo' : 'From the video'}</p>${bodyHtml(m.transcript)}</div>`);
      }
      const link = `${site}/m/${encodeURIComponent(e.id)}`;
      if (ready.some(m => m.kind === 'audio')) {
        bits.push(`<p class="media-link">🎙 Hear ${xml(e.name)}’s voice memo: <a href="${xml(link)}">${xml(link)}</a></p>`);
      }
      if (ready.some(m => m.kind === 'video')) {
        bits.push(`<p class="media-link">▶ Watch the video: <a href="${xml(link)}">${xml(link)}</a></p>`);
      }
      if (e.link_url && /^https?:\/\//i.test(e.link_url)) {
        bits.push(`<p class="media-link">Link: <a href="${xml(e.link_url)}">${xml(e.link_url)}</a></p>`);
      }

      const rel = settings.relationship(e.relationship).short;
      const where = [e.place, e.event].filter(Boolean).join(', ');
      const tail = [where, e.year ? String(e.year) : ''].filter(Boolean).join(', ');
      const sig = `— ${e.name || 'Anonymous'}${rel ? ', ' + rel : ''}${tail ? ' · ' + tail : ''}`;
      bits.push(`<p class="sig">${xml(sig)}</p>`);
      bits.push('</section>');
      parts.push(bits.join('\n'));
    });
    page(id, c.title, 'chapter', parts.join('\n'), { chapterIndex: ci });
  });

  // Index of contributors
  if (authorChapters.size) {
    const names = [...authorChapters.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    const items = names.map(n => {
      const links = [...n.refs.entries()].sort((a, b) => a[0] - b[0])
        .map(([ci, anchor]) => `<a href="chapter-${ci + 1}.xhtml#${anchor}">${xml(chapters[ci].title)}</a>`);
      return `<li>${xml(n.name)}: ${links.join(', ')}</li>`;
    });
    page('contributors', 'The people who shared', 'index', `<h1>The people who shared</h1>\n<ul class="plain">\n${items.join('\n')}\n</ul>`,
      { landmark: 'index', landmarkLabel: 'Contributors' });
  }

  // Colophon
  const glassLine = G.bookLine(glasses || 0, w.first);
  const imprint = get('book_imprint').trim(), closing = get('book_closing').trim();
  page('colophon', 'Colophon', 'colophon', `<h1>About this book</h1>
<p>This book was made from memories shared at <a href="${xml(site)}">${xml(site)}</a>.</p>
<p>${xml(editionLabel)}, ${memoryCount} ${memoryCount === 1 ? 'memory' : 'memories'} from ${authorChapters.size} ${authorChapters.size === 1 ? 'person' : 'people'}.</p>
${glassLine ? `<p>${xml(glassLine)}</p>\n` : ''}${imprint ? md(imprint, { xhtml: true }) + '\n' : ''}<p>Made ${xml(isoDay(stamp))}.</p>${closing ? `\n<p class="closing">${xml(closing)}</p>` : ''}`, { landmark: 'colophon', landmarkLabel: 'Colophon' });

  /* ---------- navigation ---------- */
  const tocPages = pages.filter(p => p.toc);
  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html ${NS}>
<head>
<meta charset="utf-8"/>
<title>Contents</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>Contents</h1>
<ol>
${tocPages.map(p => `<li><a href="${p.href}">${xml(p.title)}</a></li>`).join('\n')}
</ol>
</nav>
<nav epub:type="landmarks" id="landmarks" hidden="hidden">
<h2>Landmarks</h2>
<ol>
${[...pages.filter(p => p.landmark).map(p => ({ type: p.landmark, href: p.href, label: p.landmarkLabel })),
  ...(pages.find(p => p.chapterIndex === 0) ? [{ type: 'bodymatter', href: pages.find(p => p.chapterIndex === 0).href, label: 'Start of the book' }] : [])]
  .map(l => `<li><a epub:type="${l.type}" href="${l.href}">${xml(l.label)}</a></li>`).join('\n')}
</ol>
</nav>
</body>
</html>
`.replace(BAD_XML, '');

  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${LOCALE}">
<head>
<meta name="dtb:uid" content="${xml(identifier)}"/>
<meta name="dtb:depth" content="1"/>
<meta name="dtb:totalPageCount" content="0"/>
<meta name="dtb:maxPageNumber" content="0"/>
</head>
<docTitle><text>${xml(bookTitle)}</text></docTitle>
<navMap>
${tocPages.map((p, i) => `<navPoint id="np-${i + 1}" playOrder="${i + 1}"><navLabel><text>${xml(p.title)}</text></navLabel><content src="${p.href}"/></navPoint>`).join('\n')}
</navMap>
</ncx>
`.replace(BAD_XML, '');

  /* ---------- package ---------- */
  const modified = new Date(stamp).toISOString().replace(/\.\d+Z$/, 'Z');
  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    ...pages.map(p => `<item id="${p.id}" href="${p.href}" media-type="application/xhtml+xml"/>`),
    ...[...images.values()].map(i => `<item id="${i.id}" href="${i.href}" media-type="image/jpeg"${i.props ? ` properties="${i.props}"` : ''}/>`)
  ];
  const spine = [
    ...pages.slice(0, 2).map(p => `<itemref idref="${p.id}"/>`),
    '<itemref idref="nav" linear="no"/>',
    ...pages.slice(2).map(p => `<itemref idref="${p.id}"/>`)
  ];
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${LOCALE}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="pub-id">${xml(identifier)}</dc:identifier>
<dc:title>${xml(bookTitle)}</dc:title>
<dc:creator>The people who knew ${xml(w.them)}</dc:creator>
<dc:language>${LOCALE}</dc:language>
<meta property="dcterms:modified">${modified}</meta>
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx">
${spine.join('\n')}
</spine>
</package>
`.replace(BAD_XML, '');

  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`;

  /* ---------- the zip ---------- */
  const name = `${settings.fileBase()}-${edition}-${isoDay(stamp)}.epub`;
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, name);
  const zip = new yazl.ZipFile();
  const opts = compress => ({ mtime, mode: 0o100644, compress, forceDosTimestamp: true });
  zip.addBuffer(Buffer.from('application/epub+zip', 'ascii'), 'mimetype', opts(false));
  zip.addBuffer(Buffer.from(container), 'META-INF/container.xml', opts(true));
  zip.addBuffer(Buffer.from(opf), 'OEBPS/content.opf', opts(true));
  zip.addBuffer(Buffer.from(nav), 'OEBPS/nav.xhtml', opts(true));
  zip.addBuffer(Buffer.from(ncx), 'OEBPS/toc.ncx', opts(true));
  zip.addBuffer(Buffer.from(CSS), 'OEBPS/style.css', opts(true));
  for (const p of pages) zip.addBuffer(Buffer.from(p.xhtml), 'OEBPS/' + p.href, opts(true));
  for (const i of images.values()) zip.addBuffer(fs.readFileSync(i.file), 'OEBPS/' + i.href, opts(true));

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(file);
    out.on('error', reject);
    out.on('close', resolve);
    zip.outputStream.on('error', reject);
    zip.outputStream.pipe(out);
    zip.end();
  });
  return { name, bytes: fs.statSync(file).size };
};
