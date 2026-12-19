/* The cover preview: fits the sheet to the window, toggles the guides, and prints.
   scripts/make-book.js waits for window.bookReady before it saves the PDF. */
(function () {
  'use strict';
  window.bookReady = false;
  var sheet = document.querySelector('.sheet');

  // Shrink the whole cover to fit narrower windows. Printing always uses the real size (cover.css).
  function fit() {
    if (!sheet) return;
    sheet.style.zoom = '';
    var room = window.innerWidth - 48;
    var s = Math.min(1, room / sheet.offsetWidth);
    if (s < 1) sheet.style.zoom = String(s);
  }

  var guides = document.querySelector('[data-guides]');
  if (guides) guides.addEventListener('change', function () { document.body.classList.toggle('show-guides', guides.checked); });
  var print = document.querySelector('[data-print]');
  if (print) print.addEventListener('click', function () { window.print(); });

  fit();
  window.addEventListener('resize', fit);

  var imgs = Array.prototype.slice.call(document.images);
  Promise.all(imgs.map(function (img) { return (img.decode ? img.decode() : Promise.resolve()).catch(function () {}); }))
    .then(function () { return document.fonts && document.fonts.ready; })
    .then(function () { window.bookReady = true; });
})();
