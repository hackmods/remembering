/* The public pages: home and the wall, one memory, the advice page, About, Share, the family room, a contributor's own page. */
'use strict';

const { html, raw, paragraphs, jsonScript, esc } = require('../lib/html');
const { LOCALE } = require('../lib/locale');
const md = require('../lib/md');
const G = require('../lib/glasses');
const layout = require('./layout');
const P = require('./parts');

function portraitBlock(ctx, portrait, cls) {
  if (portrait) return html`<figure class="${cls}">${P.picture(portrait, { sizes: cls === 'hero__portrait' ? '(min-width: 720px) 400px, 85vw' : '180px', eager: true, alt: `Portrait of ${ctx.settings.words().name}` })}</figure>`;
  return '';
}

/* ---------- cards on the wall ---------- */

function card(ctx, e, scope) {
  const photos = e.media.filter(m => m.kind === 'photo' && m.status === 'ready');
  const vids = e.media.filter(m => m.kind === 'video' && m.status === 'ready');
  const voice = e.media.find(m => m.kind === 'audio' && m.status === 'ready');
  const lead = photos[0] || null;
  const leadVideo = !lead && vids[0];
  const ex = P.excerpt(e.body, lead || leadVideo ? 300 : 520);
  const more = photos.length + vids.length - 1;
  const href = `/m/${e.id}`;
  return html`<article class="card${lead || leadVideo ? ' card--media' : ''}${e.featured ? ' card--featured' : ''}" data-id="${e.id}">
  ${lead ? html`<div class="card__media">${P.picture(lead, { sizes: '(min-width: 1100px) 340px, (min-width: 700px) 45vw, 92vw' })}${more > 0 ? html`<span class="card__more">+${more}</span>` : ''}</div>` : ''}
  ${leadVideo ? html`<div class="card__media card__media--video">${P.poster(leadVideo, 480) ? html`<img src="${P.poster(leadVideo, 480)}" alt="" loading="lazy" width="${leadVideo.w || 16}" height="${leadVideo.h || 9}">` : ''}<span class="card__play" aria-hidden="true">▶</span></div>` : ''}
  <div class="card__body">
    <p class="card__chapter">${P.chapterLabel(ctx.entries, e)}${scope === 'family' && e.visibility === 'family' ? html` <span class="pill pill--family">family only</span>` : ''}</p>
    ${e.title ? html`<h3 class="card__title">${e.title}</h3>` : ''}
    ${ex.text ? html`<p class="card__text">${ex.text}</p>` : ''}
    <p class="card__by">— ${P.byline(ctx, e)}</p>
    <div class="card__foot">
      ${voice ? html`<button class="listen" type="button" data-src="${P.mediaUrl(voice, 'audio.m4a')}" data-name="${e.name}" aria-label="Listen to ${e.name}'s voice memo">▶ Listen${voice.duration ? html` <span>${P.duration(voice.duration)}</span>` : ''}</button>` : ''}
      <a class="card__link" href="${href}">${ex.cut || photos.length > 1 || vids.length ? 'Read it all' : 'Open'}<span class="sr"> (${e.name})</span></a>
    </div>
  </div>
</article>`;
}

function cards(ctx, list, scope) { return html`${list.map(e => card(ctx, e, scope))}`; }

function filterBar(ctx, q, base) {
  const link = (patch, label, active) => {
    const p = new URLSearchParams();
    const next = Object.assign({}, q, patch);
    for (const k of ['chapter', 'rel', 'has', 'sort']) if (next[k]) p.set(k, next[k]);
    const s = p.toString();
    return html`<a class="chip${active ? ' chip--on' : ''}" href="${base}${s ? '?' + s : ''}#wall"${active ? raw(' aria-current="true"') : ''}>${label}</a>`;
  };
  return html`<div class="filters" role="navigation" aria-label="Filter memories">
  <div class="filters__row">${link({ chapter: '' }, 'Everything', !q.chapter)}${ctx.entries.chapters().map(c => link({ chapter: c.key }, c.title, q.chapter === c.key))}</div>
  <div class="filters__row filters__row--small">
    ${link({ has: q.has === 'photo' ? '' : 'photo' }, 'With photos', q.has === 'photo')}
    ${link({ has: q.has === 'video' ? '' : 'video' }, 'With video', q.has === 'video')}
    ${link({ has: q.has === 'voice' ? '' : 'voice' }, 'Voice memos', q.has === 'voice')}
    <label class="filters__rel"><span class="sr">How people knew ${ctx.settings.words().them}</span>
      <select data-filter-rel>
        <option value="">Everyone</option>
        ${ctx.settings.relationships().map(r => html`<option value="${r.key}"${q.rel === r.key ? raw(' selected') : ''}>${r.label}</option>`)}
      </select></label>
    ${link({ sort: q.sort === 'shuffle' ? '' : 'shuffle' }, q.sort === 'shuffle' ? 'Newest first' : 'Shuffle', false)}
  </div>
</div>`;
}

function wall(ctx, list, q, scope, base) {
  const params = new URLSearchParams();
  for (const k of ['chapter', 'rel', 'has', 'sort', 'seed']) if (q[k]) params.set(k, q[k]);
  if (scope === 'family') params.set('scope', 'family');
  return html`<section class="wall-section" id="wall" aria-label="Memories">
  <div class="wrap">
    <h2 class="section-title">The wall</h2>
    ${filterBar(ctx, q, base)}
    ${q.has === 'voice' && list.entries.length ? html`<p class="play-all"><button class="btn btn--small" type="button" data-play-all>Play all the voice memos</button></p>` : ''}
    ${list.entries.length ? html`<div class="wall" data-wall data-next="${(q.offset || 0) + list.entries.length}" data-query="${params.toString()}">${cards(ctx, list.entries, scope)}</div>`
      : html`<div class="empty"><p>${q.chapter || q.has || q.rel ? 'Nothing here yet.' : 'The first memories will appear here soon.'}</p><p><a class="btn" href="/share">Be one of the first to share</a></p></div>`}
    ${list.more ? html`<p class="load-more"><a class="btn btn--ghost-dark" data-load-more href="${base}?${(() => { const p = new URLSearchParams(params); p.delete('scope'); p.set('offset', (q.offset || 0) + list.entries.length); return p.toString(); })()}#wall">Show more memories</a></p>` : ''}
  </div>
</section>
<div class="player" data-player hidden><button type="button" class="player__stop" data-player-stop aria-label="Stop">■</button><span data-player-label></span></div>`;
}

/* ---------- home ---------- */

function home(ctx, d) {
  const s = ctx.settings;
  const w = s.words();
  const deadline = s.get('deadline');
  const sharingLine = d.sharing === 'closed' ? 'Sharing has closed. Thank you, everyone.'
    : d.sharing === 'late' ? 'The book is being put together, but you can still share: late memories go on the wall.'
    : deadline ? `Sharing is open until ${P.fmtDeadline(deadline)}. After that, we put the book together.` : `Share as many memories as you like. They will all be kept for ${w.their} family, and they can go into a book.`;
  const first = w.first;
  const body = html`
<section class="hero">
  <div class="hero__inner${d.portrait ? '' : ' hero__inner--words'}">
    ${portraitBlock(ctx, d.portrait, 'hero__portrait')}
    <div class="hero__words">
      <p class="hero__kicker">In memory of</p>
      <h1 class="hero__name">${s.get('display_name')}</h1>
      <p class="hero__years">${s.fullName() ? html`${s.fullName()}<br>` : ''}${s.lifeDates().split(' – ').map((x, i) => html`${i ? ' – ' : ''}<span class="nowrap">${x}</span>`)}</p>
      ${s.get('tagline') ? html`<p class="hero__tagline">${s.get('tagline')}</p>` : ''}
      <div class="hero__actions">
        ${d.sharing !== 'closed' ? html`<a class="btn btn--light btn--big" href="/share">Share a memory</a>` : ''}
        <a class="btn btn--ghost" href="#wall">Read the wall</a>
      </div>
      <p class="hero__deadline">${sharingLine}</p>
    </div>
  </div>
</section>
<section class="intro">
  <div class="wrap intro__inner">
    <p class="intro__text">${s.get('intro')}</p>
    <div class="intro__side">
      <p class="stat"><strong>${d.totals.memories}</strong> ${d.totals.memories === 1 ? 'memory' : 'memories'} from <strong>${d.totals.people}</strong> ${d.totals.people === 1 ? 'person' : 'people'}</p>
      ${G.enabled(s) ? html`<div class="glass-wrap">
      <button class="glass" type="button" data-glass data-raised-label="You raised a glass to ${first}"><span data-glass-label>Raise a glass to ${first}</span> <span class="glass__count" data-glass-count>${G.shown(d.glasses) ? d.glasses.toLocaleString(LOCALE) : ''}</span></button>
      <p class="glass-nudge" data-glass-nudge role="status"></p>
      <template data-glass-nudge-text>${d.sharing !== 'closed'
        ? html`Cheers. Got a story about ${w.them}? <a href="/share">Share a memory →</a>`
        : html`Cheers. Thank you for being here.`}</template>
      </div>` : ''}
    </div>
  </div>
</section>
${d.featured.length ? html`<section class="featured" aria-label="Featured memories"><div class="wrap"><h2 class="section-title">A few to start with</h2>
<div class="featured__row">${d.featured.map(e => card(ctx, e, 'public'))}</div></div></section>` : ''}
${wall(ctx, d.list, d.q, 'public', '/')}`;
  return layout(ctx, { body, bodyClass: 'page-home', darkHead: true, scripts: ['/js/wall.js'], portraitImage: d.portrait ? P.mediaUrl(d.portrait, '1600.jpg') : null });
}

/* ---------- one memory ---------- */

function entryPage(ctx, e, o) {
  const s = ctx.settings;
  const photos = e.media.filter(m => m.kind === 'photo');
  const vids = e.media.filter(m => m.kind === 'video');
  const voices = e.media.filter(m => m.kind === 'audio');
  const prompt = s.prompt(e.prompt);
  const heading = e.title || prompt.label;
  const firstPhoto = photos.find(m => m.status === 'ready');
  const body = html`
<article class="memory wrap wrap--narrow">
  <p class="memory__chapter"><a href="/?chapter=${e.chapter || e.prompt}#wall">${P.chapterLabel(ctx.entries, e)}</a>
    ${e.visibility === 'family' ? html`<span class="pill pill--family">family only</span>` : ''}
    ${o.scope === 'admin' && e.status !== 'approved' ? html`<span class="pill pill--warn">${e.status}</span>` : ''}</p>
  <h1 class="memory__title">${heading}</h1>
  ${e.body ? html`<div class="memory__text">${paragraphs(e.body)}</div>` : ''}
  <p class="memory__by">— ${P.byline(ctx, e)}</p>
  ${voices.length ? html`<div class="memory__voices">${voices.map(m => P.audio(m, e.name))}</div>` : ''}
  ${photos.length ? html`<div class="gallery${photos.length === 1 ? ' gallery--one' : ''}" data-gallery>
    ${photos.map((m, i) => html`<figure class="gallery__item">${m.status === 'ready' ? html`<a href="${P.mediaUrl(m, '1600.jpg')}" data-lightbox="${i}" data-w="${m.w}" data-h="${m.h}" data-caption="${m.caption || ''}">${P.picture(m, { sizes: photos.length === 1 ? '(min-width: 760px) 720px, 100vw' : '(min-width: 760px) 360px, 50vw', alt: `Photo shared by ${e.name}` })}</a>` : html`<div class="media-pending">Still being prepared…</div>`}
    ${m.caption ? html`<figcaption>${m.caption}</figcaption>` : ''}</figure>`)}
  </div>` : ''}
  ${vids.map(m => P.video(m))}
  ${e.link_url ? P.embed(e.link_url) : ''}
  <div class="memory__actions">
    <a class="btn" href="/share">Share your own memory</a>
    <a class="btn btn--ghost-dark" href="/#wall">Back to the wall</a>
    ${o.scope === 'admin' ? html`<a class="btn btn--ghost-dark" href="/admin/e/${e.id}">Edit (moderator)</a>` : ''}
  </div>
  <details class="request">
    <summary>Request a change</summary>
    <form data-request class="stack" novalidate>
      <input type="hidden" name="entry" value="${e.id}">
      <label>What should change? <textarea name="message" rows="3" required maxlength="4000" placeholder="A wrong name, a photo you're in, something that should come down…"></textarea></label>
      <label>How can we reach you? (optional) <input name="contact" maxlength="200" autocomplete="email"></label>
      <button class="btn btn--small" type="submit">Send to the moderators</button>
      <p class="form-note" data-request-note role="status"></p>
    </form>
  </details>
  <p class="memory__id">Memory ${e.id} · shared ${P.fmtDate(e.created_at)}</p>
</article>`;
  return layout(ctx, {
    title: `${e.name}: ${heading}`, description: P.excerpt(e.body || heading, 180).text, ogType: 'article', canonical: `/m/${e.id}`,
    image: firstPhoto && firstPhoto.status === 'ready' && e.visibility === 'public' ? P.mediaUrl(firstPhoto, '1600.jpg') : null,
    noindex: e.visibility === 'family', body, bodyClass: 'page-memory', scripts: ['/js/lightbox.js']
  });
}

/* ---------- advice ---------- */

function notes(ctx, d) {
  const s = ctx.settings;
  const w = s.words();
  const title = s.get('notes_title') || ctx.entries.chapterTitle('advice');
  const body = html`
<section class="notes-hero">
  <div class="wrap wrap--narrow">
    <p class="hero__kicker">Worth remembering</p>
    <h1 class="notes-hero__title">${title}</h1>
    <p class="notes-hero__lead">${s.get('notes_intro')}</p>
    <p><a class="btn btn--light" href="/share?prompt=advice">Add something ${w.they} told you</a></p>
  </div>
</section>
<section class="notes wrap" data-note-title="${title}" data-note-site="${s.get('site_name')}">
  ${d.entries.length ? html`<div class="notes__grid">${d.entries.map(e => html`<figure class="note" data-note>
    <blockquote class="note__text" data-note-text>${P.excerpt(e.title ? e.title + ' — ' + e.body : e.body, 600).text}</blockquote>
    <figcaption class="note__by" data-note-by>— ${e.name}${s.relationship(e.relationship).short ? ', ' + s.relationship(e.relationship).short : ''}</figcaption>
    <div class="note__actions"><a href="/m/${e.id}">Read it</a><button type="button" class="linkish" data-note-save>Save as a picture</button></div>
  </figure>`)}</div>`
    : html`<div class="empty empty--dark"><p>Nothing here yet. What did ${w.they} tell you?</p><p><a class="btn btn--light" href="/share?prompt=advice">Share it</a></p></div>`}
</section>`;
  return layout(ctx, { title, description: `${s.get('notes_intro')}`, body, bodyClass: 'page-notes', darkHead: true, scripts: ['/js/notes-card.js'] });
}

/* ---------- About ---------- */

function about(ctx, d) {
  const s = ctx.settings;
  const w = s.words();
  const timeline = s.get('timeline') || [];
  const elsewhere = s.get('elsewhere') || [];
  const body = html`
<section class="about wrap wrap--narrow">
  <div class="about__head${d.portrait ? '' : ' about__head--words'}">
    ${portraitBlock(ctx, d.portrait, 'about__portrait')}
    <div>
      <h1 class="about__name">${s.get('display_name')}</h1>
      ${s.fullName() || s.get('hometown') ? html`<p class="about__legal">${[s.fullName(), s.get('hometown')].filter(Boolean).join(' · ')}</p>` : ''}
      <p class="about__dates">${s.lifeDates().split(' – ').map((x, i) => html`${i ? ' – ' : ''}<span class="nowrap">${x}</span>`)}</p>
      ${s.get('tagline') ? html`<p class="about__tagline">${s.get('tagline')}</p>` : ''}
    </div>
  </div>
  ${!s.get('about_md') && ctx.mod ? html`<p class="notice">Moderators: the About page has no text yet. Write it in <a href="/admin/settings#pages">Settings</a>.</p>` : ''}
  ${s.get('about_md') ? html`<div class="prose">${md(s.get('about_md'))}</div>` : ''}
  ${timeline.length ? html`<h2 class="section-title">${w.Their} life, briefly</h2><ol class="timeline">${timeline.map(t => html`<li><span class="timeline__year">${t.year}</span><span class="timeline__text">${t.text}</span></li>`)}</ol>` : ''}
  ${s.get('service_md') ? html`<h2 class="section-title">Celebrating ${w.their} life</h2><div class="prose">${md(s.get('service_md'))}</div>` : ''}
  ${s.get('fund_url') ? html`<p class="about__fund"><a class="btn" href="${s.get('fund_url')}" rel="noopener" target="_blank">${s.get('fund_label') || `Give in ${w.their} memory`} ↗</a></p>` : ''}
  ${elsewhere.length ? html`<h2 class="section-title">${w.first} elsewhere</h2><ul class="elsewhere">${elsewhere.map(l => html`<li><a href="${l.url}" rel="noopener" target="_blank">${l.title}</a>${l.by ? html` <span class="muted">· ${l.by}</span>` : ''}</li>`)}</ul>` : ''}
  <div class="about__cta"><p>${d.totals.people ? `${d.totals.people} ${d.totals.people === 1 ? 'person has' : 'people have'} shared a memory so far.` : 'Be the first to share a memory.'}</p><a class="btn btn--big btn--light" href="/share">Share a memory</a></div>
</section>`;
  return layout(ctx, { title: `About ${w.name}`, body, bodyClass: 'page-about', portraitImage: d.portrait ? P.mediaUrl(d.portrait, '1600.jpg') : null });
}

/* ---------- Share ---------- */

// One card, in the order people think: what you remember, anything to add, who you are, then the small choices.
// Only the name, how you knew the person and something to share are needed; everything else has a sensible default or folds away.
function share(ctx, d) {
  const s = ctx.settings;
  const L = d.limits;
  const A = !!d.admin;
  const w = s.words(), first = w.first;
  // Back to the year they were born, or a hundred years when that isn't set.
  const thisYear = new Date().getFullYear(), born = Number(String(s.get('born') || '').slice(0, 4));
  const years = []; for (let y = thisYear; y >= Math.max(1900, born || thisYear - 100); y--) years.push(y);
  const places = s.get('places') || [];
  const closed = d.sharing === 'closed' && !A;
  const prompts = s.prompts().filter(p => p.key !== 'free');
  const body = closed ? html`<section class="wrap wrap--narrow share"><h1>Sharing has closed</h1><p>Thank you to everyone who shared a memory of ${first}. You can still <a href="/#wall">read the wall</a>.</p></section>` : html`
<section class="share wrap wrap--narrow" data-share ${A ? raw('data-admin="1"') : ''}>
  <div class="share__head">
    <p class="hero__kicker">${A ? 'Moderators' : 'Share a memory'}</p>
    <h1>${A ? 'Add a memory for someone' : `Tell us about ${first}`}</h1>
    ${A ? html`<p>For a story someone phoned in, photos they handed you, or a Facebook post they said you could use. It goes in the queue like any other.</p>`
      : html`<p>${s.get('share_intro')}</p>
      ${d.sharing === 'late' ? html`<p class="notice">The book is already being put together, so this may not make it in, but it will go on the wall and into the archive for ${w.their} family.</p>` : s.get('deadline') ? html`<p class="notice notice--soft">Sharing for the book is open until <strong>${P.fmtDeadline(s.get('deadline'))}</strong>.</p>` : ''}`}
  </div>
  <div class="inapp" data-inapp hidden><strong>Tip:</strong> you're in the Facebook or Instagram browser. Writing and photos work here, but for a voice memo or a big video, tap <strong>⋯</strong> and choose <strong>Open in browser</strong>.</div>

  <form class="share__form" data-share-form novalidate autocomplete="on">
    <div class="sf">
      <p class="sf__label" id="prompt-label">Need somewhere to start? <span class="optional">Pick one, or just write.</span></p>
      <div class="prompts" role="radiogroup" aria-labelledby="prompt-label">
        <input type="radio" name="prompt" value="free" checked hidden data-hint="Anything at all.">
        ${prompts.map(p => html`<label class="prompt-option"><input type="radio" name="prompt" value="${p.key}" data-hint="${p.hint}"><span>${p.label}</span></label>`)}
      </div>
      <label class="field field--memory"><span class="field__label" data-prompt-label>${A ? 'Their memory' : 'Your memory'}</span>
        <span class="field__hint" data-prompt-hint>Anything at all.</span>
        <textarea name="body" rows="7" maxlength="20000" placeholder="Start anywhere…" data-autogrow></textarea></label>
      <p class="saved-note" data-saved-note aria-live="polite"></p>
    </div>

    <div class="sf">
      <p class="sf__label">Add a voice memo, photos or video <span class="optional">(optional)</span></p>
      <div class="media-row" data-drop>
        <div class="recorder" data-recorder>
          <button type="button" class="media-btn media-btn--rec" data-rec-start><span class="rec-btn__dot" aria-hidden="true"></span> Record your voice</button>
          <div class="recorder__live" data-rec-live hidden>
            <span class="rec-time" data-rec-time aria-live="off">0:00</span>
            <span class="rec-meter" aria-hidden="true"><span data-rec-level></span></span>
            <button type="button" class="btn btn--small btn--ghost-dark" data-rec-pause>Pause</button>
            <button type="button" class="btn btn--small" data-rec-stop>Done</button>
          </div>
          <p class="recorder__error" data-rec-error role="alert" hidden></p>
        </div>
        <div class="drop">
          <input type="file" id="files" name="files" multiple accept="image/*,video/*,audio/*,.heic,.heif,.mov,.m4a" data-files class="sr">
          <label for="files" class="media-btn media-btn--files">Add photos or video</label>
        </div>
      </div>
      <p class="sf__hint">Talk for up to 10 minutes, the way you'd tell it to a friend. iPhone photos and videos are fine (up to ${L.maxFiles} files).</p>
      <details class="tip"><summary>Already have a voice memo on your iPhone?</summary><p>Open Voice Memos, tap the memo, tap <strong>⋯</strong>, then <strong>Share</strong> → <strong>Save to Files</strong>. Then add it with "Add photos or video".</p></details>
      <ul class="files" data-file-list aria-live="polite"></ul>
      <label class="check check--rights" data-rights hidden><input type="checkbox" name="rights" value="1"> <span>${A ? 'They have' : 'I have'} the right to share these photos and videos.</span></label>
    </div>

    <div class="sf">
      <div class="row">
        <label class="field"><span class="field__label">${A ? 'Their name' : 'Your name'}</span>
          <input name="name" required maxlength="80" autocomplete="${A ? 'off' : 'name'}" placeholder="How people know ${A ? 'them' : 'you'}"></label>
        <label class="field"><span class="field__label">How ${A ? 'they' : 'you'} knew ${first}</span>
          <select name="relationship" required><option value="">Choose one…</option>${s.relationships().map(r => html`<option value="${r.key}">${r.label}</option>`)}</select></label>
      </div>
      <label class="field"><span class="field__label">${A ? 'Their email' : 'Your email'} <span class="optional">(optional, never shown)</span></span>
        <span class="field__hint">We'll send ${A ? 'them' : 'you'} a private link to add to it or change it later.</span>
        <input name="email" type="email" inputmode="email" maxlength="254" autocomplete="${A ? 'off' : 'email'}"></label>
      <label class="check" data-notify hidden><input type="checkbox" name="notify" value="1"> <span>Email ${A ? 'them' : 'me'} once when the book is ready.</span></label>
      ${A ? html`<label class="field"><span class="field__label">How they said it was OK <span class="optional">(for the record)</span></span><input name="note" maxlength="1000" placeholder="Phoned me on Sunday; Facebook post, asked in Messenger…"></label>` : ''}
    </div>

    <div class="sf sf--choices">
      <label class="check"><input type="checkbox" name="family" value="1"> <span><strong>Family only.</strong> Only ${w.their} family will see it, in their private room. Leave this off to put it on the wall for everyone.</span></label>
      <label class="check"><input type="checkbox" name="book" value="1" checked> <span>It can go in the book for ${w.their} family and friends.</span></label>
      <details class="more" data-more>
        <summary>Add when and where, or a link <span class="optional">(optional)</span></summary>
        <div class="more__body">
          <div class="row">
            <label class="field field--small"><span class="field__label">Year</span>
              <select name="year"><option value="">Not sure</option>${years.map(y => html`<option>${y}</option>`)}</select></label>
            <label class="field"><span class="field__label">Where was it?</span>
              <input name="place" maxlength="120" ${places.length ? raw(' list="places"') : ''} placeholder="${places[0] || 'A town, a workplace, a kitchen table…'}">${places.length ? html`<datalist id="places">${places.map(v => html`<option value="${v}">`)}</datalist>` : ''}</label>
          </div>
          <label class="field"><span class="field__label">What was the occasion?</span><input name="event" maxlength="120" placeholder="A wedding, a holiday, an ordinary Tuesday…"></label>
          <label class="field"><span class="field__label">A link to a video, post or clip</span>
            <span class="field__hint">Long videos are easiest as a YouTube, Google Drive or Dropbox link.</span>
            <input name="link" type="url" inputmode="url" maxlength="500" placeholder="https://"></label>
        </div>
      </details>
      <div class="hp" aria-hidden="true"><label>Website <input name="website" tabindex="-1" autocomplete="off"></label></div>
    </div>

    <div class="share__submit">
      <p class="form-error" data-form-error role="alert" tabindex="-1" hidden></p>
      <button class="btn btn--big" type="submit" data-submit>${A ? 'Add this memory' : 'Share this memory'}</button>
      <p class="muted share__fine">A moderator reads every memory before it goes up. ${A ? '' : 'You can change or remove yours any time.'}</p>
    </div>
  </form>

  <div class="thanks" data-thanks hidden tabindex="-1">
    <h2>Thank you${A ? '' : raw(', <span data-thanks-name></span>')}.</h2>
    <p data-thanks-lead>${A ? "It's in the queue." : "We've got it. A moderator will put it up soon."}</p>
    <div class="thanks__uploads" data-thanks-uploads hidden>
      <p><strong>Your files are still uploading.</strong> Please keep this page open until they finish.</p>
      <div class="progress"><span data-thanks-progress></span></div>
    </div>
    <div class="thanks__link" ${A ? raw('hidden') : ''}>
      <p><strong>Your private link.</strong> Keep it to change your memory or add more later${raw(' <span data-thanks-emailed hidden>(we\'ve emailed it to you too)</span>')}:</p>
      <p class="copy"><input readonly data-thanks-url aria-label="Your private link"><button type="button" class="btn btn--small" data-copy>Copy</button></p>
    </div>
    <p class="thanks__actions"><button type="button" class="btn" data-share-another>Share another memory</button> <a class="btn btn--ghost-dark" href="${A ? '/admin' : '/#wall'}">${A ? 'Back to the queue' : 'Read the wall'}</a></p>
  </div>
  ${jsonScript('share-config', { limits: L, admin: A, first })}
</section>`;
  return layout(ctx, { title: A ? 'Add a memory' : 'Share a memory', description: `Share a memory, photo, video or voice memo of ${w.name}.`, body, bodyClass: 'page-share', admin: A, noindex: A,
    scripts: closed ? [] : ['/js/uploader.js', '/js/recorder.js', '/js/share.js'] });
}

/* ---------- the family room ---------- */

function familyGate(ctx, d) {
  const { first } = ctx.settings.words();
  const body = html`<section class="wrap wrap--narrow gate">
  <h1>${d.forEntry ? 'This memory is for the family' : 'The family room'}</h1>
  ${d.notSet ? html`<p>The family room isn't open yet.</p>` : html`
  <p>${d.forEntry ? `Whoever shared it asked that only ${first}'s family see it.` : `Memories some people shared only with ${first}'s family, alongside everything on the wall.`} Enter the family passcode to see it.</p>
  <form method="post" action="/family" class="stack gate__form">
    <input type="hidden" name="next" value="${d.next || '/family'}">
    <label class="field"><span class="field__label">Family passcode</span><input name="passcode" type="password" autocomplete="current-password" required autofocus></label>
    ${d.error ? html`<p class="form-error" role="alert">That passcode isn't right.</p>` : ''}
    <button class="btn" type="submit">Open</button>
  </form>
  <p class="muted">Family: ask whoever set up the site for the passcode.</p>`}
</section>`;
  return layout(ctx, { title: 'Family room', body, noindex: true });
}

function familyHome(ctx, d) {
  const body = html`<section class="wrap family-head">
  <p class="hero__kicker">For ${ctx.settings.words().first}'s family</p>
  <h1>The family room</h1>
  <p>Everything on the public wall, plus what people shared only with you: <strong>${d.totals.memories}</strong> memories from <strong>${d.totals.people}</strong> people. Ones marked <span class="pill pill--family">family only</span> aren't on the public site.</p>
</section>
${wall(ctx, d.list, d.q, 'family', '/family')}`;
  return layout(ctx, { title: 'Family room', body, noindex: true, scripts: ['/js/wall.js'] });
}

/* ---------- a contributor's own page ---------- */

function myPage(ctx, e, o) {
  const status = {
    pending: ['Waiting to go up', 'A moderator will read it soon.'],
    approved: [e.visibility === 'family' ? 'In the family room' : 'On the wall', ''],
    hidden: ['Not shown', "The moderators haven't put this one up. If that seems wrong, use \"Request a change\" on any memory."]
  }[e.status] || ['', ''];
  const body = html`
<section class="my wrap wrap--narrow" data-my data-token="${o.token}">
  <p class="hero__kicker">Your memory</p>
  <h1>${ctx.settings.prompt(e.prompt).label}</h1>
  <p class="my__status"><span class="pill${e.status === 'approved' ? ' pill--ok' : ''}">${status[0]}</span> ${status[1]} ${e.status === 'approved' ? html`<a href="/m/${e.id}">See it</a>` : ''}</p>
  ${e.pending_body != null ? html`<p class="notice">Your edit is waiting for a moderator. Until then, the earlier version stays up.</p>` : ''}
  <p class="muted">This page is private: anyone with its address can change your memory. Bookmark it, or keep the email.</p>
  <form class="stack" data-my-form>
    <label class="field"><span class="field__label">Your name</span><input name="name" value="${e.name}" maxlength="80" required></label>
    <label class="field"><span class="field__label">Your memory</span><textarea name="body" rows="10" maxlength="20000" data-autogrow>${e.pending_body != null ? e.pending_body : e.body}</textarea></label>
    <div class="choices">
      <label class="choice"><input type="radio" name="visibility" value="public"${e.visibility === 'public' ? raw(' checked') : ''}><span><strong>Everyone</strong></span></label>
      <label class="choice"><input type="radio" name="visibility" value="family"${e.visibility === 'family' ? raw(' checked') : ''}><span><strong>Family only</strong></span></label>
    </div>
    <label class="check"><input type="checkbox" name="book" value="1"${e.book ? raw(' checked') : ''}> <span>It can go in the book.</span></label>
    ${e.email ? html`<label class="check"><input type="checkbox" name="notify" value="1"${e.notify_book ? raw(' checked') : ''}> <span>Email me once when the book is ready.</span></label>` : ''}
    <p class="form-error" data-form-error role="alert" hidden></p>
    <p><button class="btn" type="submit">Save changes</button> <span class="form-note" data-my-note role="status"></span></p>
  </form>

  <h2 class="section-title">Photos, videos and voice memos</h2>
  <ul class="files files--mine" data-my-media>${e.media.filter(m => !m.hidden).map(m => html`<li class="file" data-media-id="${m.id}">
    <span class="file__thumb">${m.status === 'ready' && m.kind === 'photo' ? html`<img src="${P.mediaUrl(m, '480.jpg')}" alt="">` : m.status === 'ready' && m.kind === 'video' ? html`<img src="${P.mediaUrl(m, 'poster-480.jpg')}" alt="">` : html`<span aria-hidden="true">${m.kind === 'audio' ? '🎙' : m.kind === 'video' ? '▶' : '📷'}</span>`}</span>
    <span class="file__name">${m.kind === 'audio' ? 'Voice memo' : m.kind === 'video' ? 'Video' : 'Photo'}${m.status === 'processing' ? ' (being prepared…)' : m.status === 'failed' ? ' (couldn\'t be read)' : ''}</span>
    <button type="button" class="linkish" data-my-remove="${m.id}">Remove</button></li>`)}</ul>
  <div class="media-row" data-drop>
    <div class="recorder" data-recorder>
      <button type="button" class="media-btn media-btn--rec" data-rec-start><span class="rec-btn__dot" aria-hidden="true"></span> Record your voice</button>
      <div class="recorder__live" data-rec-live hidden><span class="rec-time" data-rec-time>0:00</span><span class="rec-meter" aria-hidden="true"><span data-rec-level></span></span>
        <button type="button" class="btn btn--small btn--ghost-dark" data-rec-pause>Pause</button><button type="button" class="btn btn--small" data-rec-stop>Done</button></div>
      <p class="recorder__error" data-rec-error role="alert" hidden></p>
    </div>
    <div class="drop"><input type="file" id="files" multiple accept="image/*,video/*,audio/*,.heic,.heif,.mov,.m4a" data-files class="sr">
      <label for="files" class="media-btn media-btn--files">Add photos or video</label></div>
  </div>
  <ul class="files" data-file-list aria-live="polite"></ul>
  <label class="check check--rights" data-rights${e.consent_rights ? raw(' hidden') : ''}><input type="checkbox" name="rights" value="1"${e.consent_rights ? raw(' checked') : ''}> <span>I have the right to share these photos and videos.</span></label>

  <details class="danger">
    <summary>Take it down</summary>
    <p>This removes your memory from the site straight away. The files are deleted for good after a week. Copies already printed or handed to the family can't be recalled.</p>
    <button type="button" class="btn btn--danger" data-withdraw>Take my memory down</button>
  </details>
  ${jsonScript('share-config', { limits: o.limits, manage: o.token, rightsGiven: !!e.consent_rights })}
</section>`;
  return layout(ctx, { title: 'Your memory', body, noindex: true, scripts: ['/js/uploader.js', '/js/recorder.js', '/js/my.js'] });
}

function lost(ctx) {
  const body = html`<section class="wrap wrap--narrow">
  <h1>Lost your private link?</h1>
  <p>If you left your email address when you shared, we'll send fresh links to everything you shared. (The old links stop working.)</p>
  <form class="stack" data-lost>
    <label class="field"><span class="field__label">Your email</span><input name="email" type="email" required autocomplete="email" inputmode="email"></label>
    <button class="btn" type="submit">Email me my links</button>
    <p class="form-note" data-lost-note role="status"></p>
  </form>
  <p class="muted">Didn't leave an email? Use "Request a change" under your memory and a moderator will help.</p>
</section>`;
  return layout(ctx, { title: 'Lost your link?', body, noindex: true });
}

function message(ctx, d) {
  const body = html`<section class="wrap wrap--narrow message"><h1>${d.title}</h1><p>${d.text}</p>
  <p>${d.link ? html`<a class="btn" href="${d.link.href}">${d.link.label}</a> ` : ''}<a class="btn btn--ghost-dark" href="/">Go to the wall</a></p></section>`;
  return layout(ctx, { title: d.title, body, noindex: true });
}

function notFound(ctx) {
  return message(ctx, { title: "We can't find that", text: "It may have been taken down, or the address has a typo. Memory codes are seven letters and numbers, like 7KQ4M2X." });
}

// Before /admin/setup is done.
function notReady(ctx) {
  const body = html`<section class="wrap wrap--narrow message"><h1>This memorial is being set up</h1>
  <p>It isn't ready for visitors yet. Please come back soon.</p>
  <p><a class="btn btn--ghost-dark" href="/admin">I'm setting it up</a></p></section>`;
  return layout(ctx, { title: 'Being set up', description: 'A memorial site that is being set up.', body, noindex: true, bare: true });
}

module.exports = { notReady, home, cards, entryPage, notes, about, share, familyGate, familyHome, myPage, lost, message, notFound };
