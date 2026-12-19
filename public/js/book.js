/* Paged.js settings for the book. Loaded before paged.polyfill.js, which reads window.PagedConfig.
   scripts/make-book.js waits for window.bookReady, then prints the PDF. */
(function () {
  'use strict';
  window.bookReady = false;

  // Screen-only preview styles, added after layout so Paged.js leaves them alone. Nothing here prints.
  var PREVIEW_CSS = '@media screen {' +
    ' html, body { background: #3b3833; }' +
    ' .pagedjs_pages { display: flex; flex-direction: column; align-items: center; gap: 24px; padding: 64px 24px; }' +
    ' .pagedjs_page { background: #fff; box-shadow: 0 6px 24px rgba(0,0,0,.35); }' +
    /* Facing pages, as in the open book: page 1 alone on the right, then 2–3, 4–5… */
    ' .book-spreads .pagedjs_pages { display: grid; grid-template-columns: repeat(2, max-content); justify-content: center; gap: 28px 0; }' +
    ' .book-spreads .pagedjs_left_page { grid-column: 1; } .book-spreads .pagedjs_right_page { grid-column: 2; }' +
    ' .book-bar { position: fixed; top: 0; left: 0; right: 0; z-index: 10; display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center; background: #191816; color: #eeeae2; font: 700 13px/1.4 system-ui, sans-serif; padding: 8px 16px; }' +
    ' .book-bar__info { flex: 1; min-width: 14em; } .book-bar__info span { font-weight: 400; color: #d6d0c5; }' +
    ' .book-bar button { font: 700 14px system-ui, sans-serif; padding: 7px 16px; border: 0; border-radius: 4px; background: #f4f1eb; color: #1d1b18; cursor: pointer; }' +
    ' .book-bar button:focus-visible, .book-bar a:focus-visible, .book-edit:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }' +
    ' .book-bar__link { color: #eeeae2; font-weight: 700; text-underline-offset: .2em; }' +
    /* "Edit" beside each memory, in the page's outer margin: opens that memory's editor in a new tab. */
    ' .memory { position: relative; }' +
    ' .book-edit { position: absolute; top: 0; font: 600 11px/1 system-ui, sans-serif; color: #fff; background: #5d4c41; padding: 4px 6px; border-radius: 3px; text-decoration: none; opacity: .8; }' +
    ' .book-edit:hover, .book-edit:focus-visible { opacity: 1; }' +
    ' .pagedjs_right_page .book-edit { right: -46px; } .pagedjs_left_page .book-edit { left: -46px; }' +
    '} @media print { .book-bar, .book-edit, .book-loading { display: none !important; } }';

  // While Paged.js works, say so: a long book can take a minute or two. This sits outside <body>,
  // because Paged.js takes everything in <body> as the book.
  var loading = null, ticker = null;
  // If layout breaks, say so rather than leaving "Laying out…" up forever.
  function failed(e) {
    if (!loading || /ResizeObserver/.test((e && e.message) || '')) return;
    clearInterval(ticker);
    loading.textContent = 'Something went wrong laying out the book. Reload the page to try again.';
  }
  function showLoading() {
    window.addEventListener('error', failed);
    window.addEventListener('unhandledrejection', failed);
    loading = document.createElement('div');
    loading.className = 'book-loading';
    loading.setAttribute('role', 'status');
    loading.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:10;background:#191816;color:#eeeae2;font:700 13px/1.4 system-ui,sans-serif;padding:10px 16px';
    loading.textContent = 'Laying out the book…';
    document.documentElement.appendChild(loading);
    ticker = setInterval(function () {
      var n = document.querySelectorAll('.pagedjs_page').length;
      if (n) loading.textContent = 'Laying out the book… ' + n + ' pages so far';
    }, 500);
  }

  // Facing pages when the window is wide enough for two, otherwise one page at a time.
  function fitSpreads() {
    var page = document.querySelector('.pagedjs_page');
    if (page) document.body.classList.toggle('book-spreads', window.innerWidth >= page.offsetWidth * 2 + 64);
  }

  function addEditLinks() {
    // The first part of each memory keeps its id; the parts Paged.js carried onto later pages don't.
    document.querySelectorAll('.pagedjs_page .memory[id^="m-"]').forEach(function (m) {
      var a = document.createElement('a');
      a.className = 'book-edit';
      a.href = '/admin/e/' + encodeURIComponent(m.id.slice(2));
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = 'Edit';
      a.setAttribute('aria-label', 'Edit this memory (opens in a new tab)');
      m.prepend(a);
    });
  }

  window.PagedConfig = {
    auto: true,
    // Every photo decoded and every font loaded before layout starts, so nothing reflows mid-book.
    before: async function () {
      showLoading();
      var imgs = Array.from(document.images);
      await Promise.all(imgs.map(function (img) { return (img.decode ? img.decode() : Promise.resolve()).catch(function () {}); }));
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
    },
    after: function (flow) {
      clearInterval(ticker);
      if (loading) loading.remove();
      loading = null;
      var warnings = [];
      try { warnings = JSON.parse(document.body.dataset.warnings || '[]'); } catch (e) {}
      window.bookInfo = { pages: flow.total, lowDpi: Number(document.body.dataset.lowDpi || 0), warnings: warnings };

      var style = document.createElement('style');
      style.textContent = PREVIEW_CSS;
      document.head.appendChild(style);

      var bar = document.createElement('div');
      bar.className = 'book-bar';
      var info = document.createElement('span');
      info.className = 'book-bar__info';
      info.textContent = flow.total + ' pages';
      var detail = document.createElement('span');
      detail.textContent = ' · ' + (document.body.dataset.label || '') +
        (window.bookInfo.lowDpi ? ' · ' + window.bookInfo.lowDpi + ' photos small for print' : '') +
        (warnings.length ? ' · ' + warnings.join(' ') : '');
      info.appendChild(detail);
      var save = document.createElement('button');
      save.type = 'button';
      save.textContent = 'Save as PDF';
      save.title = 'Opens the print window: choose “Save as PDF” as the printer';
      save.addEventListener('click', function () { window.print(); });
      bar.append(info);
      // The cover's width depends on this page count, so offer it from here (print sizes only, not Letter).
      var trim = document.body.dataset.trim;
      if (trim === 'kdp' || trim === 'lulu') {
        var cover = document.createElement('a');
        cover.className = 'book-bar__link';
        cover.href = '/admin/book/cover?trim=' + trim + '&pages=' + flow.total + '&edition=' + encodeURIComponent(document.body.dataset.edition || 'public');
        cover.target = '_blank';
        cover.rel = 'noopener';
        cover.textContent = 'Make the cover';
        bar.append(cover);
      }
      bar.append(save);
      document.body.prepend(bar);

      addEditLinks();
      fitSpreads();
      window.addEventListener('resize', fitSpreads);
      window.bookReady = true;
    }
  };
})();
