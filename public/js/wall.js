/* ==========================================================================
   The wall: cards go into JS-built columns, each new card into the
   shortest one, so "Show more" adds to the bottom without reshuffling
   what's already on screen. Also: the voice player, "Play all", the
   relationship filter, and "Raise a glass".
   ========================================================================== */
(function () {
  'use strict';

  const wall = document.querySelector('[data-wall]');

  /* ---------- columns ---------- */

  let cols = [];
  function colCount() { const w = wall.clientWidth; return w >= 1080 ? 3 : w >= 680 ? 2 : 1; }
  function shortest() { return cols.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a)); }
  function place(cards) { cards.forEach(c => shortest().appendChild(c)); }
  function layout() {
    if (!wall) return;
    const all = Array.from(wall.querySelectorAll('.card')).sort((a, b) => (a.dataset.order | 0) - (b.dataset.order | 0));
    all.forEach((c, i) => { if (!c.dataset.order) c.dataset.order = i; });
    const n = colCount();
    if (cols.length === n && wall.classList.contains('is-masonry')) return;
    wall.classList.add('is-masonry');
    cols.forEach(c => c.remove());
    cols = [];
    for (let i = 0; i < n; i++) { const c = document.createElement('div'); c.className = 'wall__col'; wall.appendChild(c); cols.push(c); }
    place(all);
  }
  if (wall) {
    layout();
    let t = null;
    window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(layout, 150); });
    // Images arriving can change heights; only new cards are placed, so nothing jumps.
  }

  /* ---------- Show more ---------- */

  const more = document.querySelector('[data-load-more]');
  if (wall && more) {
    more.addEventListener('click', async e => {
      e.preventDefault();
      more.textContent = 'Loading…';
      more.setAttribute('aria-busy', 'true');
      const q = new URLSearchParams(wall.dataset.query || '');
      q.set('offset', wall.dataset.next || '0');
      try {
        const r = await fetch('/api/wall?' + q.toString(), { credentials: 'same-origin' });
        const d = await r.json();
        const tmp = document.createElement('div');
        tmp.innerHTML = d.html;
        const cards = Array.from(tmp.querySelectorAll('.card'));
        const start = wall.querySelectorAll('.card').length;
        cards.forEach((c, i) => { c.dataset.order = start + i; });
        place(cards);
        wall.dataset.next = d.next;
        if (cards[0]) { const link = cards[0].querySelector('.card__link'); if (link) link.focus({ preventScroll: true }); }
        if (!d.more) more.parentElement.remove();
        else { more.textContent = 'Show more memories'; more.removeAttribute('aria-busy'); }
      } catch (err) {
        location.href = more.href;
      }
    });
  }

  /* ---------- relationship filter ---------- */

  const rel = document.querySelector('[data-filter-rel]');
  if (rel) rel.addEventListener('change', () => {
    const u = new URL(location.href);
    if (rel.value) u.searchParams.set('rel', rel.value); else u.searchParams.delete('rel');
    u.searchParams.delete('offset');
    u.hash = 'wall';
    location.href = u.toString();
  });

  /* ---------- voices: one at a time, and "Play all" ---------- */

  const player = document.querySelector('[data-player]');
  const audio = new Audio();
  audio.preload = 'none';
  let current = null, queue = [];
  function label(btn) { return btn.dataset.name ? btn.dataset.name + "'s voice memo" : 'Voice memo'; }
  function stop() {
    audio.pause();
    if (current) { current.classList.remove('is-playing'); current.setAttribute('aria-pressed', 'false'); }
    current = null; queue = [];
    if (player) player.hidden = true;
  }
  function play(btn) {
    if (current) { current.classList.remove('is-playing'); current.setAttribute('aria-pressed', 'false'); }
    current = btn;
    audio.src = btn.dataset.src;
    audio.play().catch(() => stop());
    btn.classList.add('is-playing');
    btn.setAttribute('aria-pressed', 'true');
    if (player) { player.hidden = false; player.querySelector('[data-player-label]').textContent = 'Playing ' + label(btn) + (queue.length ? ` · ${queue.length} more` : ''); }
  }
  audio.addEventListener('ended', () => { if (queue.length) play(queue.shift()); else stop(); });
  document.addEventListener('click', e => {
    const btn = e.target.closest('.listen');
    if (btn) { e.preventDefault(); if (current === btn) stop(); else { queue = []; play(btn); } return; }
    if (e.target.closest('[data-player-stop]')) stop();
    if (e.target.closest('[data-play-all]')) {
      const all = Array.from(document.querySelectorAll('.wall .listen'));
      if (!all.length) return;
      queue = all.slice(1);
      play(all[0]);
    }
  });

  /* ---------- Raise a glass ---------- */

  // One glass per visitor (the server checks too). Once raised the button stays raised, and a
  // tap only says cheers and points to "Share a memory": the toast shouldn't stand in for a story.
  const glass = document.querySelector('[data-glass]');
  if (glass) {
    const count = glass.querySelector('[data-glass-count]');
    const label = glass.querySelector('[data-glass-label]');
    const nudge = document.querySelector('[data-glass-nudge]');
    const nudgeText = document.querySelector('[data-glass-nudge-text]');
    let raised = false;
    try { raised = !!localStorage.getItem('memorial-glass'); } catch (e) {}
    const showRaised = () => { glass.classList.add('is-raised'); if (label) label.textContent = glass.dataset.raisedLabel; };
    const sayCheers = () => {
      if (!nudge || !nudgeText) return;
      nudge.textContent = '';
      nudge.appendChild(nudgeText.content.cloneNode(true));
    };
    if (raised) showRaised();
    glass.addEventListener('click', () => {
      sayCheers();
      if (raised) return;
      raised = true;
      showRaised();
      try { localStorage.setItem('memorial-glass', '1'); } catch (e) {}
      window.memorialPost('/api/glass', {}).then(d => {
        if (d && d.count) count.textContent = Number(d.count).toLocaleString(document.documentElement.lang || undefined);
      }).catch(() => {});
    });
  }
})();
