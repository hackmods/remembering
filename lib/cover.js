/* ==========================================================================
   The print cover (/admin/book/cover): back, spine and front on one sheet,
   with the printer's bleed all round, sized for the book's page count.

   Spine widths are the printers' own published formulas:
     Amazon KDP  pages × 0.0025 in (cream paper) or × 0.002252 in (white)
     Lulu        pages ÷ 444 + 0.06 in (paperback, perfect bound)
   Their cover calculators have the last word: a spine width typed on the
   Exports page replaces the formula.
   KDP prints its barcode in a 2 × 1.2 in box at the bottom of the back
   cover, by the spine; nothing goes there.
   ========================================================================== */

'use strict';

const { html } = require('./html');
const { LOCALE } = require('./locale');
const { TRIMS, qrSvg } = require('./book');
const md = require('./md');

const BLEED = 0.125;
const PAPERS = {
  cream: { name: 'Cream paper', perPage: 0.0025 },
  white: { name: 'White paper', perPage: 0.002252 }
};
const TONES = { dark: 'Dark, with light lettering', light: 'Light, with dark lettering' };
const MIN_PAGES = { kdp: 24, lulu: 32 };
const SPINE_TEXT_FROM = 80;   // pages: KDP's rule for lettering on the spine
const SAFE = 0.25;            // in: keep lettering this far inside the trim and the folds
const BARCODE = { w: 2, h: 1.2, inset: 0.25 };

const inch = v => String(Math.round(v * 10000) / 10000);

function spineFor(trimKey, pages, paper) {
  if (trimKey === 'lulu') return pages / 444 + 0.06;
  return pages * (PAPERS[paper] || PAPERS.cream).perPage;
}

// Everything the cover's size depends on, cleaned up. Printers count pages in pairs.
function layoutFor(q) {
  const trimKey = q.trim === 'lulu' ? 'lulu' : 'kdp';
  const trim = TRIMS[trimKey];
  const warnings = [];
  let pages = Math.floor(Number(q.pages));
  if (!Number.isFinite(pages) || pages < 1) {
    pages = 100;
    warnings.push('No page count was given, so the spine width is a guess. Open the cover from the book preview, or type the page count on the Exports page.');
  }
  pages = Math.min(pages + (pages % 2), 1000);
  if (pages < MIN_PAGES[trimKey]) warnings.push(`${trimKey === 'lulu' ? 'Lulu' : 'Amazon KDP'} needs at least ${MIN_PAGES[trimKey]} pages for a paperback.`);
  const paper = PAPERS[q.paper] ? q.paper : 'cream';
  const typed = Number(q.spine);
  const spine = Number.isFinite(typed) && typed > 0 && typed < 3 ? typed : spineFor(trimKey, pages, paper);
  const spineText = pages >= SPINE_TEXT_FROM && spine >= 0.2;
  return {
    trimKey, trim, pages, paper, spine, spineText, typedSpine: spine === typed, warnings,
    w: trim.w, h: trim.h,
    width: BLEED * 2 + trim.w * 2 + spine,
    height: BLEED * 2 + trim.h,
    tone: TONES[q.tone] ? q.tone : 'dark',
    edition: q.edition === 'family' ? 'family' : 'public'
  };
}

function render(o) {
  const { settings, siteUrl, asset, mediaUrl } = o;
  const s = k => settings.get(k);
  const L = layoutFor(o);
  const title = s('book_title') || s('display_name') || 'Memories';
  const back = String(s('book_back_text') || '').trim();
  const base = siteUrl();
  const short = base.replace(/^https?:\/\//, '').replace(/^www\./, '');
  const portrait = s('book_portrait') === false ? null : (o.portrait || null);
  if (!s('final_domain')) L.warnings.push(`The QR code points to ${base}, which isn't marked as the permanent address yet.`);
  const label = `${L.trim.name}, ${L.pages} pages, ${L.trimKey === 'lulu' ? '' : PAPERS[L.paper].name.toLowerCase() + ', '}spine ${inch(L.spine)} in${L.typedSpine ? ' (as typed)' : ''}. Whole cover ${inch(L.width)} × ${inch(L.height)} in.`;

  // Positions, in inches from the sheet's top left corner.
  const x = { back: BLEED, spine: BLEED + L.w, front: BLEED + L.w + L.spine };
  const css = `
  @page { size: ${inch(L.width)}in ${inch(L.height)}in; margin: 0; }
  .sheet { width: ${inch(L.width)}in; height: ${inch(L.height)}in; }
  .panel { top: ${BLEED}in; height: ${L.h}in; }
  .back { left: ${x.back}in; width: ${L.w}in; }
  .spine { left: ${inch(x.spine)}in; width: ${inch(L.spine)}in; }
  .front { left: ${inch(x.front)}in; width: ${L.w}in; }
  .panel--inset { padding: ${SAFE + 0.25}in; }
  .spine__text { font-size: ${inch(Math.min(11, Math.max(6, L.spine * 72 * 0.42)))}pt; }
  .guide--trim { left: ${BLEED}in; top: ${BLEED}in; width: ${inch(L.width - BLEED * 2)}in; height: ${L.h}in; }
  .guide--fold1 { left: ${inch(x.spine)}in; } .guide--fold2 { left: ${inch(x.front)}in; }
  .guide--safe-back { left: ${inch(x.back + SAFE)}in; width: ${inch(L.w - SAFE * 2)}in; }
  .guide--safe-front { left: ${inch(x.front + SAFE)}in; width: ${inch(L.w - SAFE * 2)}in; }
  .guide--safe-back, .guide--safe-front { top: ${BLEED + SAFE}in; height: ${inch(L.h - SAFE * 2)}in; }
  .guide--barcode { left: ${inch(x.spine - BARCODE.inset - BARCODE.w)}in; top: ${inch(BLEED + L.h - BARCODE.inset - BARCODE.h)}in; width: ${BARCODE.w}in; height: ${BARCODE.h}in; }`;

  return String(html`<!doctype html>
<html lang="${LOCALE}">
<head>
<meta charset="utf-8">
<title>${title} — cover (${L.trim.name}, ${L.pages} pages)</title>
<meta name="robots" content="noindex">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${asset('/css/cover.css')}">
<style>${css}</style>
<script src="${asset('/js/cover.js')}" defer></script>
</head>
<body class="cover cover--${L.tone} show-guides" data-warnings="${JSON.stringify(L.warnings)}">
<div class="cover-bar" role="region" aria-label="Cover preview">
  <p class="cover-bar__info"><strong>Cover</strong> · ${label}${L.warnings.length ? html` <span class="cover-bar__warn">${L.warnings.join(' ')}</span>` : ''}</p>
  <label class="cover-bar__guides"><input type="checkbox" data-guides checked> Show the trim, folds and safe area</label>
  <button type="button" data-print title="Opens the print window: choose “Save as PDF” as the printer">Save as PDF</button>
</div>
<div class="sheet-wrap"><div class="sheet">
  <section class="panel back panel--inset" aria-label="Back cover">
    ${L.edition === 'family' ? html`<p class="back__edition">Family edition</p>` : ''}
    ${back ? html`<div class="back__text">${md(back)}</div>` : ''}
    <div class="back__qr">${qrSvg(base)}<p>More memories, voices and videos<br><strong>${short}</strong></p></div>
  </section>
  <section class="panel spine" aria-label="Spine">
    ${L.spineText ? html`<p class="spine__text"><span class="spine__title">${title}</span><span class="spine__years">${settings.years()}</span></p>` : ''}
  </section>
  <section class="panel front panel--inset" aria-label="Front cover">
    ${portrait ? html`<figure class="front__portrait"><img src="${mediaUrl(portrait, 'print.jpg')}" width="${portrait.w || 4}" height="${portrait.h || 5}" alt=""></figure>` : ''}
    <h1 class="front__title">${title}</h1>
    ${s('book_subtitle') ? html`<p class="front__sub">${s('book_subtitle')}</p>` : ''}
    <p class="front__names">${settings.fullName() ? html`${settings.fullName()}<br>` : ''}${settings.years()}</p>
  </section>
  <div class="guides" aria-hidden="true">
    <div class="guide guide--trim"></div><div class="guide guide--fold guide--fold1"></div><div class="guide guide--fold guide--fold2"></div>
    <div class="guide guide--safe guide--safe-back"></div><div class="guide guide--safe guide--safe-front"></div>
    <div class="guide guide--barcode"><span>The printer's barcode goes here</span></div>
  </div>
</div></div>
</body>
</html>`);
}

module.exports = { render, layoutFor, spineFor, PAPERS, TONES, BLEED };
