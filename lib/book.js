/* ==========================================================================
   The book, as HTML laid out into pages by Paged.js (/admin/book).
   scripts/make-book.js turns it into the print PDF with Edge or Chrome.

   Trims: kdp (6×9, Amazon KDP), lulu (6×9, Lulu), letter (home printing).
   bleed=1 adds the printer's bleed (KDP: 6.125×9.25; Lulu: 6.25×9.25).
   check=1 marks photos too small to print sharply. type=large sets bigger type.
   Settings → The book: title, subtitle, dedication, foreword, copyright note,
   last line, portrait, order inside chapters, right-hand chapter starts.
   Only memories whose sharer said yes to the book are in it, and the
   public edition only has the public ones (entries.bookEntries decides).
   ========================================================================== */

'use strict';

const QRCode = require('qrcode');
const { html, raw, paragraphs } = require('./html');
const md = require('./md');
const G = require('./glasses');
const { LOCALE } = require('./locale');

const TRIMS = {
  kdp: { name: 'Amazon KDP 6 × 9 in', w: 6, h: 9, bleed: { w: 6.125, h: 9.25 } },
  lulu: { name: 'Lulu 6 × 9 in', w: 6, h: 9, bleed: { w: 6.25, h: 9.25 } },
  letter: { name: 'Letter 8.5 × 11 in', w: 8.5, h: 11, bleed: null }
};

// A QR code as an inline SVG path, made synchronously (qrcode.create gives the module grid).
function qrSvg(text) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size, q = 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.get(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  return raw(`<svg class="qr" viewBox="0 0 ${n + q * 2} ${n + q * 2}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="QR code"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#000"/></svg>`);
}

// A CSS string for generated content (the running head), safe inside <style>.
const cssString = v => '"' + String(v).replace(/[\\"<>\n\r]/g, c => '\\' + c.charCodeAt(0).toString(16).padStart(6, '0')) + '"';

// The book's chapters with their memories in the order Settings asks for (the ebook uses this too).
const ORDERS = {
  featured: 'Featured first, then in the order they were shared',
  shared: 'In the order they were shared',
  year: 'By the year it happened (memories without a year go last)',
  hand: 'Arranged by hand (Book & exports → Arrange the memories)'
};
function bookChapters(entries, settings, edition) {
  const how = settings.get('book_order');
  const shared = (a, b) => ((a.created_at || 0) - (b.created_at || 0)) || String(a.id).localeCompare(String(b.id));
  // Arranged by hand: memories not moved yet (new ones) go at the end of their chapter, featured first.
  const featured = (a, b) => ((b.featured || 0) - (a.featured || 0)) || ((a.rank || 0) - (b.rank || 0)) || shared(a, b);
  const cmp = how === 'shared' ? shared
    : how === 'year' ? (a, b) => ((a.year || 1e4) - (b.year || 1e4)) || shared(a, b)
    : how === 'hand' ? (a, b) => ((a.book_pos == null ? 1e9 : a.book_pos) - (b.book_pos == null ? 1e9 : b.book_pos)) || featured(a, b)
    : featured;
  return entries.bookEntries(edition).map(c => Object.assign(c, { entries: c.entries.slice().sort(cmp) }));
}

const shortUrl = u => u.replace(/^https?:\/\//, '').replace(/^www\./, '');

// KDP's inside (gutter) margin grows with the page count.
function gutterFor(pages) {
  return pages <= 150 ? 0.5 : pages <= 300 ? 0.625 : pages <= 500 ? 0.75 : 0.875;
}

function estimatePages(chapters, trim, large) {
  const perPage = Math.round((trim === 'letter' ? 520 : 300) * (large ? 0.7 : 1));
  let words = 0, photos = 0, memories = 0;
  for (const c of chapters) for (const e of c.entries) {
    memories++;
    words += String(e.body || '').split(/\s+/).length + 30;
    photos += e.media.filter(m => m.kind === 'photo').length;
  }
  return Math.ceil(words / perPage + photos * 0.55 + memories * 0.15 + chapters.length * 2 + 14);
}

function render(o) {
  const { entries, settings, siteUrl, edition, check, asset, mediaUrl } = o;
  const s = k => settings.get(k);
  const w = settings.words();
  const glassLine = G.bookLine(o.glasses || 0, w.first);
  const trimKey = TRIMS[o.trim] ? o.trim : 'kdp';
  const trim = TRIMS[trimKey];
  const bleed = !!(o.bleed && trim.bleed);
  const size = bleed ? trim.bleed : { w: trim.w, h: trim.h };
  const large = !!o.large;
  const chapters = bookChapters(entries, settings, edition);
  const total = chapters.reduce((n, c) => n + c.entries.length, 0);
  const pagesGuess = estimatePages(chapters, trimKey, large);
  const gutter = trimKey === 'letter' ? 0.75 : gutterFor(pagesGuess);
  const outer = trimKey === 'letter' ? 0.75 : (bleed ? 0.6 : 0.55);
  const top = trimKey === 'letter' ? 0.8 : 0.7, bottom = trimKey === 'letter' ? 0.9 : 0.8;
  const base = siteUrl();
  const portrait = s('book_portrait') === false ? null : (o.portrait || null);
  const warnings = [];
  if (!total) warnings.push(edition === 'family' ? 'No memories are in the book yet.' : 'No public memories are in the book yet.');
  if (!s('final_domain')) warnings.push(`The QR codes point to ${base}, which isn't marked as the permanent address yet.`);
  let lowDpi = 0, memoryCount = 0;

  // Contributors, for the index: name -> [memory anchor ids].
  const people = new Map();

  const memory = e => {
    memoryCount++;
    const key = e.name.trim().toLowerCase();
    if (!people.has(key)) people.set(key, { name: e.name.trim(), ids: [] });
    people.get(key).ids.push(e.id);
    const rel = settings.relationship(e.relationship);
    const where = [e.place, e.event].filter(Boolean).join(', ');
    const place = [where, e.year].filter(Boolean).join(', ');
    const photos = e.media.filter(m => m.kind === 'photo' && m.status === 'ready');
    const voice = e.media.some(m => m.kind === 'audio' && m.status === 'ready');
    // What was said in a voice memo or video, when a moderator has written it down: the book can't play it.
    const spoken = e.media.filter(m => (m.kind === 'audio' || m.kind === 'video') && m.status === 'ready' && m.transcript && m.transcript.trim());
    const video = e.media.some(m => m.kind === 'video' && m.status === 'ready') || /youtu|vimeo/.test(e.link_url || '');
    const url = `${base}/m/${e.id}`;
    return html`<article class="memory" id="m-${e.id}">
  ${e.title ? html`<h3 class="memory__title">${e.title}</h3>` : ''}
  ${e.body ? html`<div class="memory__body">${paragraphs(e.body)}</div>` : ''}
  ${photos.map(m => {
    if (m.low_dpi) lowDpi++;
    const w = m.w || 4, h = m.h || 3;
    const tall = h > w * 1.15;
    return html`<figure class="photo${tall ? ' photo--tall' : ''}${check && m.low_dpi ? ' photo--lowdpi' : ''}">
      <img src="${mediaUrl(m, 'print.jpg')}" width="${w}" height="${h}" alt="${m.alt || m.caption || ''}">
      ${m.caption ? html`<figcaption>${m.caption}</figcaption>` : ''}
      ${check && m.low_dpi ? html`<span class="lowdpi-badge">Small for print (${w}×${h})</span>` : ''}</figure>`;
  })}
  ${spoken.map(m => html`<div class="transcript"><p class="transcript__label">${m.kind === 'audio' ? 'From the voice memo' : 'From the video'}</p>${paragraphs(m.transcript)}</div>`)}
  <p class="sig">— <span class="sig__name">${e.name}</span>${rel.short ? `, ${rel.short}` : ''}${place ? html`<span class="sig__where"> · ${place}</span>` : ''}</p>
  ${voice || video ? html`<div class="listen">
    ${qrSvg(url)}
    <p><strong>${voice && video ? `Hear ${e.name} and watch the video` : voice ? `Hear ${e.name} tell it` : 'Watch the video'}</strong><br>
    Scan the code, or go to<br><span class="listen__url">${shortUrl(url)}</span></p></div>` : ''}
</article>`;
  };

  // Right-hand starts are marked on each element: Paged.js matches break rules without <body>, so a body class can't steer them.
  const recto = s('book_chapters_on_right') ? ' recto' : '';
  const body = chapters.map((c, i) => html`<section class="chapter${recto}" id="ch-${c.key}">
  <header class="chapter__opener"><p class="chapter__num">${['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'][i] || i + 1}</p>
    <h2 class="chapter__title">${c.title}</h2><p class="chapter__ornament" aria-hidden="true">✦</p></header>
  ${c.entries.map(memory)}
</section>`);

  const index = [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  const title = s('book_title') || s('display_name') || 'Memories';
  const imprint = String(s('book_imprint') || '').trim();
  const closing = String(s('book_closing') || '').trim();

  return String(html`<!doctype html>
<html lang="${LOCALE}">
<head>
<meta charset="utf-8">
<title>${title} — book (${edition}, ${trim.name})</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${asset('/css/book.css')}">
<style>
  @page { size: ${size.w}in ${size.h}in; margin: ${top}in ${outer}in ${bottom}in ${gutter}in; }
  @page :left { margin-left: ${outer}in; margin-right: ${gutter}in; @top-left { content: ${raw(cssString(title))}; font: italic 400 8.5pt Fraunces, serif; color: #5d4c41; } }
  @page :right { margin-left: ${gutter}in; margin-right: ${outer}in; }
</style>
<script src="${asset('/js/book.js')}"></script>
<script src="${asset('/vendor/paged.polyfill.js')}"></script>
</head>
<body class="book book--${trimKey}${check ? ' book--check' : ''}${large ? ' book--large' : ''}${s('book_chapters_on_right') ? ' book--recto' : ''}" data-low-dpi="${lowDpi}" data-trim="${trimKey}" data-edition="${edition}" data-label="${edition === 'family' ? 'Family edition' : 'Public edition'} · ${trim.name}${bleed ? ' with bleed' : ''}${large ? ' · larger type' : ''}" data-warnings="${JSON.stringify(warnings)}">

<section class="front title-page${recto}">
  ${portrait ? html`<figure class="frontispiece"><img src="${mediaUrl(portrait, 'print.jpg')}" width="${portrait.w || 4}" height="${portrait.h || 5}" alt=""></figure>` : ''}
  <h1 class="title-page__title">${title}</h1>
  ${s('book_subtitle') ? html`<p class="title-page__sub">${s('book_subtitle')}</p>` : ''}
  <p class="title-page__names">${settings.fullName() ? html`${settings.fullName()}<br>` : ''}${settings.years()}</p>
</section>

<section class="front copyright">
  <p>${title}${s('book_subtitle') ? `: ${s('book_subtitle')}` : ''}</p>
  <p>Memories of ${settings.nameAndDates()}, shared by the people who knew ${w.them}${s('hometown') ? ` in ${s('hometown')} and beyond` : ''}.
  Each memory belongs to the person who shared it, and appears here with their permission.</p>
  ${imprint ? html`<div class="copyright__note">${md(imprint)}</div>` : ''}
  <p>${edition === 'family' ? 'Family edition: includes memories shared only with the family. Please keep it in the family.' : 'Public edition.'}</p>
  <p>More memories, voices and videos: ${shortUrl(base)}</p>
  <p>Set in Fraunces and Atkinson Hyperlegible. ${new Date().getFullYear()}.</p>
</section>

${s('book_dedication') ? html`<section class="front dedication"><div>${md(s('book_dedication'))}</div></section>` : ''}

${total ? html`<nav class="front toc${recto}" aria-label="Contents"><h2>Contents</h2><ol>
  ${s('book_foreword') ? html`<li><a href="#foreword"><span>Foreword</span><span class="toc__dots" aria-hidden="true"></span></a></li>` : ''}
  ${chapters.map(c => html`<li><a href="#ch-${c.key}"><span>${c.title}</span><span class="toc__dots" aria-hidden="true"></span></a></li>`)}
  ${total ? html`<li><a href="#people"><span>The people in this book</span><span class="toc__dots" aria-hidden="true"></span></a></li>` : ''}
</ol></nav>` : ''}

${s('book_foreword') ? html`<section class="front foreword" id="foreword"><h2>Foreword</h2>${md(s('book_foreword'))}</section>` : ''}

${body}

${total ? html`<section class="back people${recto}" id="people"><h2>The people in this book</h2>
  <ul>${index.map(p => html`<li><span class="people__name">${p.name}</span> <span class="people__pages">${raw(p.ids.map(id => `<a href="#m-${id}"></a>`).join(', '))}</span></li>`)}</ul>
</section>` : ''}

<section class="back colophon"><p class="chapter__ornament" aria-hidden="true">✦</p>
  ${total ? html`<p>${memoryCount} ${memoryCount === 1 ? 'memory' : 'memories'} from ${index.length} ${index.length === 1 ? 'person' : 'people'}.</p>` : ''}
  ${glassLine ? html`<p>${glassLine}</p>` : ''}
  ${closing ? html`<p>${closing}</p>` : ''}</section>
</body>
</html>`);
}

module.exports = { render, TRIMS, ORDERS, bookChapters, qrSvg, gutterFor, cssString };
