/* The advice page: "Save as a picture" draws the note on a 1080×1350 index card, ready for Instagram or a phone's lock screen. */
(function () {
  'use strict';

  const W = 1080, H = 1350, PAD = 110;

  function wrap(ctx, text, maxWidth) {
    const words = text.split(/\s+/), lines = [];
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; } else line = test;
    }
    if (line) lines.push(line);
    return lines;
  }

  async function draw(text, by, title, site) {
    try { await Promise.all([document.fonts.load('400 60px Fraunces'), document.fonts.load('900 60px Fraunces'), document.fonts.load('700 30px "Atkinson Hyperlegible"')]); } catch (e) {}
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    // The card, its faint rules and a dark line along the top.
    ctx.fillStyle = '#191816'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fffdf9'; ctx.fillRect(60, 60, W - 120, H - 120);
    ctx.strokeStyle = 'rgba(29,27,24,.1)'; ctx.lineWidth = 2;
    for (let y = 250; y < H - 120; y += 64) { ctx.beginPath(); ctx.moveTo(60, y); ctx.lineTo(W - 60, y); ctx.stroke(); }
    ctx.fillStyle = '#3b3833'; ctx.fillRect(60, 60, W - 120, 6);

    // The note: as big as fits.
    let size = 64, lines;
    ctx.textBaseline = 'alphabetic';
    for (; size >= 34; size -= 2) {
      ctx.font = `400 ${size}px Fraunces, Georgia, serif`;
      lines = wrap(ctx, text, W - PAD * 2);
      if (lines.length * size * 1.35 < H - 520) break;
    }
    if (lines.length * size * 1.35 >= H - 520) {
      const keep = Math.floor((H - 520) / (size * 1.35));
      lines = lines.slice(0, keep);
      lines[keep - 1] = lines[keep - 1].replace(/\s*\S*$/, '') + '…';
    }
    ctx.fillStyle = '#3b3833';
    ctx.font = '900 160px Fraunces, Georgia, serif';
    ctx.fillText('“', PAD - 20, 260);
    ctx.fillStyle = '#1d1b18';
    ctx.font = `400 ${size}px Fraunces, Georgia, serif`;
    let y = 300;
    for (const l of lines) { ctx.fillText(l, PAD, y); y += size * 1.35; }

    ctx.font = '700 36px "Atkinson Hyperlegible", system-ui, sans-serif';
    ctx.fillStyle = '#3b3833';
    ctx.fillText(by, PAD, Math.min(y + 40, H - 260));

    ctx.fillStyle = '#191816';
    ctx.fillRect(60, H - 210, W - 120, 150);
    ctx.fillStyle = '#eeeae2';
    ctx.font = '600 46px Fraunces, Georgia, serif';
    ctx.fillText(title, PAD, H - 135, W - PAD * 2);
    ctx.font = '400 28px "Atkinson Hyperlegible", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(251,241,223,.85)';
    ctx.fillText(site + ' · ' + location.host, PAD, H - 90, W - PAD * 2);
    return new Promise(r => c.toBlob(r, 'image/png'));
  }

  document.addEventListener('click', async e => {
    const btn = e.target.closest('[data-note-save]');
    if (!btn) return;
    const card = btn.closest('[data-note]');
    const { noteTitle, noteSite } = btn.closest('[data-note-title]').dataset;
    const text = card.querySelector('[data-note-text]').textContent.trim();
    const by = card.querySelector('[data-note-by]').textContent.trim();
    btn.disabled = true;
    const was = btn.textContent;
    btn.textContent = 'Making it…';
    try {
      const blob = await draw(text, by, noteTitle, noteSite);
      const file = new File([blob], 'advice.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] }) && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
        await navigator.share({ files: [file], title: noteTitle }).catch(() => {});
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = file.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      }
    } finally { btn.disabled = false; btn.textContent = was; }
  });
})();
