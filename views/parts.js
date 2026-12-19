/* Small pieces every page uses: media tags, excerpts, dates, embeds. */
'use strict';

const { html, raw, esc } = require('../lib/html');
const { LOCALE } = require('../lib/locale');

const mediaUrl = (m, variant) => `/media/${m.id}/${variant}?v=${m.rotate || 0}`;
const variants = m => { try { return JSON.parse(m.variants || '[]'); } catch (e) { return []; } };

// A responsive photo. sizes: the CSS sizes attribute.
function picture(m, opts) {
  opts = opts || {};
  const v = variants(m);
  const widths = [480, 960, 1600].filter(w => v.includes(`${w}.webp`));
  if (!widths.length) return html`<div class="media-pending">Still being prepared…</div>`;
  const w = m.w || 4, h = m.h || 3;
  const alt = m.alt || m.caption || opts.alt || '';
  return html`<picture>
<source type="image/webp" srcset="${widths.map(x => `${mediaUrl(m, x + '.webp')} ${x}w`).join(', ')}" sizes="${opts.sizes || '(min-width: 900px) 33vw, 100vw'}">
<img src="${mediaUrl(m, (widths.includes(960) ? 960 : widths[0]) + '.jpg')}" srcset="${widths.map(x => `${mediaUrl(m, x + '.jpg')} ${x}w`).join(', ')}" sizes="${opts.sizes || '(min-width: 900px) 33vw, 100vw'}"
 width="${w}" height="${h}" alt="${alt}" loading="${opts.eager ? 'eager' : 'lazy'}" decoding="async"${opts.cls ? raw(` class="${esc(opts.cls)}"`) : ''}>
</picture>`;
}

function poster(m, size) { return variants(m).includes(`poster-${size || 960}.jpg`) ? mediaUrl(m, `poster-${size || 960}.jpg`) : ''; }

function video(m) {
  if (m.status !== 'ready') return html`<div class="media-pending">This video is still being prepared. Check back soon.</div>`;
  return html`<figure class="memory-video"><video controls playsinline preload="metadata" poster="${poster(m)}" width="${m.w || 16}" height="${m.h || 9}">
<source src="${mediaUrl(m, 'web.mp4')}" type="video/mp4"></video>${m.caption ? html`<figcaption>${m.caption}</figcaption>` : ''}</figure>`;
}

function audio(m, name) {
  if (m.status !== 'ready') return html`<div class="media-pending">This voice memo is still being prepared. Check back soon.</div>`;
  return html`<figure class="memory-audio"><figcaption>${m.caption || (name ? `${name}'s voice memo` : 'Voice memo')} ${m.duration ? html`<span class="muted">(${duration(m.duration)})</span>` : ''}</figcaption>
<audio controls preload="none" src="${mediaUrl(m, 'audio.m4a')}"></audio>
${m.transcript ? html`<details class="transcript"><summary>Read it</summary><div>${raw(esc(m.transcript).replace(/\n/g, '<br>'))}</div></details>` : ''}</figure>`;
}

function duration(s) {
  s = Math.round(Number(s) || 0);
  const m = Math.floor(s / 60), r = s % 60;
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

// The first ~n characters, cut at a word.
function excerpt(text, n) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return { text: t, cut: false };
  const cut = t.slice(0, n);
  return { text: cut.slice(0, Math.max(cut.lastIndexOf(' '), n - 30)).replace(/[,;:.\-–—\s]+$/, '') + '…', cut: true };
}

// Like excerpt, but keeps paragraph breaks (the moderation queue).
function clip(text, n) {
  const t = String(text || '').trim();
  if (t.length <= n) return { text: t, cut: false };
  const cut = t.slice(0, n);
  return { text: cut.slice(0, Math.max(cut.search(/\s\S*$/), n - 30)).replace(/[,;:.\-–—\s]+$/, '') + '…', cut: true };
}

function fmtDate(ms) { return new Date(ms).toLocaleDateString(LOCALE, { year: 'numeric', month: 'long', day: 'numeric' }); }
function fmtDateTime(ms) { return new Date(ms).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }); }
function fmtDeadline(d) {
  if (!d) return '';
  const t = Date.parse(d + 'T12:00:00');
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(LOCALE, { month: 'long', day: 'numeric', year: 'numeric' }) : d;
}

// "— Sam, neighbor · The allotments, 2019"
function byline(ctx, e) {
  const rel = ctx.settings.relationship(e.relationship);
  const where = [e.place, e.event].filter(Boolean).join(', ');
  const when = e.year ? String(e.year) : '';
  const place = [where, when].filter(Boolean).join(', ');
  return html`<span class="by__name">${e.name}</span>${rel.short ? html`<span class="by__rel">, ${rel.short}</span>` : ''}${place ? html`<span class="by__where"> · ${place}</span>` : ''}`;
}

// YouTube and Vimeo play inside the page (privacy-enhanced); anything else is a button.
function embed(url) {
  if (!url) return '';
  let u;
  try { u = new URL(url); } catch (e) { return ''; }
  const host = u.hostname.replace(/^www\.|^m\./, '');
  let yt = null;
  if (host === 'youtu.be') yt = u.pathname.slice(1);
  else if (host === 'youtube.com' && u.pathname === '/watch') yt = u.searchParams.get('v');
  else if (host === 'youtube.com' && /^\/(shorts|embed|live)\//.test(u.pathname)) yt = u.pathname.split('/')[2];
  if (yt && /^[\w-]{6,20}$/.test(yt)) {
    return html`<div class="embed"><iframe src="https://www.youtube-nocookie.com/embed/${yt}" title="Video" loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>`;
  }
  const vm = host === 'vimeo.com' && /^\/(\d{5,12})/.exec(u.pathname);
  if (vm) return html`<div class="embed"><iframe src="https://player.vimeo.com/video/${vm[1]}?dnt=1" title="Video" loading="lazy" allow="fullscreen; picture-in-picture" allowfullscreen></iframe></div>`;
  const label = /facebook|fb\.watch/.test(host) ? 'Watch on Facebook' : /instagram/.test(host) ? 'See it on Instagram' : /drive\.google/.test(host) ? 'Open in Google Drive'
    : /dropbox/.test(host) ? 'Open in Dropbox' : /tiktok/.test(host) ? 'Watch on TikTok' : /podcasts\.apple|spotify/.test(host) ? 'Listen' : 'Open the link';
  return html`<p><a class="btn btn--ghost-dark" href="${url}" rel="nofollow ugc noopener" target="_blank">${label} ↗</a></p>`;
}

const chapterLabel = (entries, e) => entries.chapterTitle(e.chapter || e.prompt);

// Little marks for what a memory holds.
function holds(e) {
  const n = k => (e.media || []).filter(m => m.kind === k).length;
  const out = [];
  if (n('photo')) out.push(`${n('photo')} photo${n('photo') > 1 ? 's' : ''}`);
  if (n('video')) out.push(`${n('video')} video${n('video') > 1 ? 's' : ''}`);
  if (n('audio')) out.push('voice memo');
  if (e.link_url) out.push('link');
  return out;
}

module.exports = { mediaUrl, variants, picture, poster, video, audio, duration, excerpt, clip, fmtDate, fmtDateTime, fmtDeadline, byline, embed, chapterLabel, holds };
