/* Photos on a memory page open full screen: arrows, swipe, Escape. Without JS they're plain links. */
(function () {
  'use strict';

  const links = Array.from(document.querySelectorAll('[data-lightbox]'));
  if (!links.length) return;
  let box = null, i = 0, opener = null, startX = null;

  function build() {
    box = document.createElement('div');
    box.className = 'lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Photo');
    box.innerHTML = '<div class="lightbox__bar"><span data-lb-count></span><div class="lightbox__nav">' +
      '<button type="button" data-lb-prev aria-label="Previous photo">‹</button><button type="button" data-lb-next aria-label="Next photo">›</button>' +
      '<button type="button" data-lb-close aria-label="Close">✕</button></div></div>' +
      '<div class="lightbox__stage"><img alt=""></div><p class="lightbox__cap" data-lb-cap></p>';
    document.body.appendChild(box);
    box.addEventListener('click', e => {
      if (e.target.closest('[data-lb-close]') || e.target.classList.contains('lightbox__stage')) close();
      else if (e.target.closest('[data-lb-prev]')) show(i - 1);
      else if (e.target.closest('[data-lb-next]')) show(i + 1);
    });
    box.addEventListener('touchstart', e => { startX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    box.addEventListener('touchend', e => {
      if (startX == null) return;
      const dx = e.changedTouches[0].clientX - startX;
      if (Math.abs(dx) > 50) show(i + (dx < 0 ? 1 : -1));
      startX = null;
    });
  }

  function show(n) {
    i = (n + links.length) % links.length;
    const a = links[i];
    const img = box.querySelector('img');
    img.src = a.href;
    const inner = a.querySelector('img');
    img.alt = inner ? inner.alt : '';
    box.querySelector('[data-lb-cap]').textContent = a.dataset.caption || '';
    box.querySelector('[data-lb-count]').textContent = links.length > 1 ? `${i + 1} of ${links.length}` : '';
    box.querySelectorAll('[data-lb-prev], [data-lb-next]').forEach(b => { b.hidden = links.length < 2; });
  }

  function open(n, from) {
    if (!box) build();
    opener = from;
    box.hidden = false;
    document.body.style.overflow = 'hidden';
    show(n);
    box.querySelector('[data-lb-close]').focus();
  }
  function close() {
    box.hidden = true;
    document.body.style.overflow = '';
    if (opener) opener.focus();
  }

  links.forEach((a, n) => a.addEventListener('click', e => { e.preventDefault(); open(n, a); }));
  document.addEventListener('keydown', e => {
    if (!box || box.hidden) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') show(i - 1);
    else if (e.key === 'ArrowRight') show(i + 1);
    else if (e.key === 'Tab') {
      const f = Array.from(box.querySelectorAll('button:not([hidden])'));
      const at = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(at + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  });
})();
