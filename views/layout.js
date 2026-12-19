/* The page around every page. */
'use strict';

const { html, raw } = require('../lib/html');
const { LOCALE } = require('../lib/locale');

function layout(ctx, o) {
  const s = ctx.settings;
  const w = s.words();
  const siteName = s.get('site_name');
  const title = o.title ? `${o.title} · ${siteName}` : siteName + (s.nameLine() ? ` (${s.nameLine()})` : '');
  const desc = o.description || s.get('tagline') || s.get('intro');
  const url = ctx.siteUrl() + (o.canonical || ctx.path);
  const image = o.image ? ctx.siteUrl() + o.image : (o.portraitImage ? ctx.siteUrl() + o.portraitImage : ctx.siteUrl() + '/img/og-default.jpg');
  const fonts = ['fraunces-latin-600-normal', 'atkinson-hyperlegible-latin-400-normal'];
  const nav = [
    ['/#wall', 'Memories'], ['/notes', s.get('notes_title')], ['/about', `About ${w.first}`]
  ].filter(([, label]) => label);
  return html`<!doctype html>
<html lang="${LOCALE}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${desc}">
<meta name="theme-color" content="#191816">
${ctx.noindex || o.noindex ? raw('<meta name="robots" content="noindex, nofollow">') : ''}
<link rel="canonical" href="${url}">
<meta property="og:site_name" content="${siteName}">
<meta property="og:title" content="${o.ogTitle || o.title || s.nameAndDates()}">
<meta property="og:description" content="${desc}">
<meta property="og:type" content="${o.ogType || 'website'}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary_large_image">
${fonts.map(f => raw(`<link rel="preload" href="/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`))}
<link rel="stylesheet" href="${ctx.asset('/css/site.css')}">
${o.admin ? raw(`<link rel="stylesheet" href="${ctx.asset('/css/admin.css')}">`) : ''}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
</head>
<body class="${o.bodyClass || ''}">
${ctx.sandbox ? html`<p class="sandbox-note">This is a demo. ${w.first} is made up and so are the memories, so feel free to try things out.</p>` : ''}
<a class="skip" href="#main">Skip to the page</a>
<header class="site-head${o.darkHead ? ' site-head--dark' : ''}">
  <a class="site-head__brand" href="/"><span class="site-head__name">${s.get('display_name') || siteName}</span><span class="site-head__years">${ctx.years}</span></a>
  ${o.bare ? '' : html`<nav class="site-head__nav" aria-label="Main">
    ${nav.map(([href, label]) => html`<a href="${href}"${ctx.path === href ? raw(' aria-current="page"') : ''}>${label}</a>`)}
    ${ctx.family && !ctx.mod ? html`<a href="/family">Family room</a>` : ''}
    ${ctx.mod ? html`<a href="/admin" class="site-head__admin">Moderate</a>` : ''}
    <a class="btn btn--small btn--light site-head__share" href="/share">Share a memory</a>
  </nav>`}
</header>
<main id="main">
${o.body}
</main>
${o.bare ? '' : html`<footer class="site-foot">
  <div class="site-foot__inner">
    <p class="site-foot__about"><strong>About this site.</strong> ${s.get('site_about')} Memories go up once a moderator has read them.
    Email addresses stay private. To change or remove something, use the "Request a change" link under any memory, or your own private link.</p>
    <p class="site-foot__links"><a href="/share">Share a memory</a> · <a href="/my">Lost your private link?</a> · <a href="/family">Family room</a> · <a href="/admin">Moderators</a></p>
  </div>
</footer>`}
<script src="${ctx.asset('/js/site.js')}" defer></script>
${(o.scripts || []).map(src => raw(`<script src="${ctx.asset(src)}" defer></script>`))}
</body>
</html>`;
}

module.exports = layout;
