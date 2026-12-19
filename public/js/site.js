/* Small things every page uses: "Request a change", "Lost your link?", growing text boxes. */
(function () {
  'use strict';

  function post(url, body) {
    return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'X-Memorial': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(r => r.json().catch(() => ({})).then(d => { if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.'); return d; }));
  }
  window.memorialPost = post;

  // "Request a change" under a memory.
  document.querySelectorAll('[data-request]').forEach(form => {
    form.addEventListener('submit', e => {
      e.preventDefault();
      const note = form.querySelector('[data-request-note]');
      const btn = form.querySelector('button[type="submit"]');
      const data = Object.fromEntries(new FormData(form));
      if (!String(data.message || '').trim()) { note.textContent = 'Please say what should change.'; return; }
      btn.disabled = true;
      post('/api/requests', data).then(() => {
        form.reset();
        note.textContent = 'Thank you. The moderators will look at it soon.';
      }).catch(err => { note.textContent = err.message; }).finally(() => { btn.disabled = false; });
    });
  });

  // "Lost your link?"
  const lost = document.querySelector('[data-lost]');
  if (lost) lost.addEventListener('submit', e => {
    e.preventDefault();
    const note = lost.querySelector('[data-lost-note]');
    const btn = lost.querySelector('button');
    btn.disabled = true;
    post('/api/my/lost', { email: lost.email.value }).then(() => {
      note.textContent = "If that address shared anything, fresh links are on their way. Check your inbox (and spam) in a few minutes.";
    }).catch(err => { note.textContent = err.message; }).finally(() => { btn.disabled = false; });
  });

  // Text boxes that grow as you write (outside the share form, which does its own).
  if (!document.querySelector('[data-share]')) {
    document.querySelectorAll('textarea[data-autogrow]').forEach(t => {
      const grow = () => { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, window.innerHeight * 0.8) + 'px'; };
      t.addEventListener('input', grow); grow();
    });
  }
})();
