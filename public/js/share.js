/* ==========================================================================
   The share form. Text is saved first: files upload as soon as they're
   picked (tied to a draft), and submitting saves the memory straight away
   while any uploads still running carry on, so a failed video never loses
   the words. What people type is kept in localStorage until it's sent.
   ========================================================================== */
(function () {
  'use strict';

  const root = document.querySelector('[data-share]');
  if (!root) return;
  const form = root.querySelector('[data-share-form]');
  const config = JSON.parse((document.getElementById('share-config') || {}).textContent || '{}');
  const admin = !!config.admin;
  const SAVE_KEY = admin ? 'memorial-share-admin' : 'memorial-share';
  const DRAFT_KEY = admin ? 'memorial-draft-admin' : 'memorial-draft';
  const $ = sel => root.querySelector(sel);
  const list = $('[data-file-list]');
  const listHome = { parent: list.parentNode, next: list.nextSibling };
  const errorBox = $('[data-form-error]');
  const files = [];          // { li, item, kind, done, failed }
  let ts = '';

  /* ---------- the draft: an id for files before the memory is saved ---------- */

  async function newDraft() {
    const r = await fetch('/api/drafts', { method: 'POST', headers: { 'X-Memorial': '1' }, credentials: 'same-origin' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Please reload the page.');
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch (e) {}
    ts = d.ts;
    return d;
  }
  let draft = null;
  try { draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); } catch (e) {}
  if (draft) ts = draft.ts;
  let draftReady = draft ? Promise.resolve(draft) : null;
  function getDraft() {
    if (!draftReady) draftReady = newDraft().then(d => (draft = d)).catch(e => { draftReady = null; throw e; });
    return draftReady;
  }
  // Fetch one now so the form's timestamp starts when the page opens.
  getDraft().catch(() => {});

  let uploader = window.MemorialUploader.create({ draft: getDraft, onChange: updateProgress });

  /* ---------- prompts ---------- */

  // The prompts are optional chips: "free" (no chip) is the default, and tapping a chosen chip again lets it go.
  const promptLabel = $('[data-prompt-label]'), promptHint = $('[data-prompt-hint]');
  const freeLabel = promptLabel.textContent;
  let lastPrompt = 'free';
  function showPrompt() {
    const r = form.querySelector('input[name="prompt"]:checked');
    if (!r) return;
    lastPrompt = r.value;
    promptLabel.textContent = r.value === 'free' ? freeLabel : r.parentElement.textContent.trim();
    promptHint.textContent = r.dataset.hint || '';
  }
  form.addEventListener('change', e => { if (e.target.name === 'prompt') showPrompt(); });
  form.addEventListener('click', e => {
    const r = e.target.closest && e.target.closest('input[name="prompt"]');
    if (!r || r.value === 'free') return;
    if (r.value === lastPrompt) { form.querySelector('input[name="prompt"][value="free"]').checked = true; showPrompt(); form.dispatchEvent(new Event('input')); }
  });
  const wanted = new URLSearchParams(location.search).get('prompt');
  if (wanted) { const r = form.querySelector(`input[name="prompt"][value="${CSS.escape(wanted)}"]`); if (r) r.checked = true; }

  /* ---------- keep what they typed ---------- */

  const KEEP = ['name', 'relationship', 'prompt', 'body', 'year', 'place', 'event', 'link', 'family', 'book', 'email', 'notify', 'note'];
  function fieldValues() {
    const out = {};
    for (const k of KEEP) {
      const els = form.querySelectorAll(`[name="${k}"]`);
      if (!els.length) continue;
      const el = els[0];
      if (el.type === 'radio') { const c = form.querySelector(`[name="${k}"]:checked`); out[k] = c ? c.value : ''; }
      else if (el.type === 'checkbox') out[k] = el.checked;
      else out[k] = el.value;
    }
    return out;
  }
  function restore(v) {
    for (const k of Object.keys(v)) {
      const els = form.querySelectorAll(`[name="${k}"]`);
      if (!els.length) continue;
      if (els[0].type === 'radio') els.forEach(el => { el.checked = el.value === v[k]; });
      else if (els[0].type === 'checkbox') els[0].checked = !!v[k];
      else els[0].value = v[k] == null ? '' : v[k];
    }
  }
  let saveTimer = null;
  const savedNote = $('[data-saved-note]');
  form.addEventListener('input', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(SAVE_KEY, JSON.stringify(fieldValues())); } catch (e) {} }, 400);
    toggles();
  });
  try {
    const saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
    if (saved && (saved.body || saved.name)) {
      restore(saved);
      if (saved.body) savedNote.textContent = "We kept what you'd written last time.";
    }
  } catch (e) {}
  showPrompt();
  // Keep the folded details open when something is already in them.
  const more = $('[data-more]');
  function openMoreIfUsed() {
    if (more && ['year', 'place', 'event', 'link'].some(k => { const el = form.querySelector(`[name="${k}"]`); return el && el.value.trim(); })) more.open = true;
  }
  openMoreIfUsed();

  /* ---------- small things that appear when needed ---------- */

  const rightsBox = $('[data-rights]'), notifyBox = $('[data-notify]');
  function toggles() {
    const live = files.filter(f => !f.removed);
    rightsBox.hidden = !live.length;
    const email = form.querySelector('[name="email"]');
    if (notifyBox) notifyBox.hidden = !(email && email.value.trim());
  }
  toggles();

  if (/FBAN|FBAV|FB_IAB|Instagram|Messenger|Line\/|MicroMessenger/i.test(navigator.userAgent)) $('[data-inapp]').hidden = false;

  document.querySelectorAll('textarea[data-autogrow]').forEach(t => {
    const grow = () => { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, window.innerHeight * 0.8) + 'px'; };
    t.addEventListener('input', grow); grow();
  });

  /* ---------- files ---------- */

  const fmtSize = b => b > 1e9 ? (b / 1073741824).toFixed(1) + ' GB' : b > 1e6 ? Math.round(b / 1048576) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  const kindOf = f => /^image\/|\.(heic|heif|jpe?g|png|webp|gif|tiff?)$/i.test(f.type + ' ' + f.name) && !/^video|^audio/.test(f.type) ? 'photo'
    : /^audio\/|\.(m4a|mp3|wav|aac|ogg|opus|amr|flac)$/i.test(f.type || f.name) || /\.(m4a|mp3|wav|aac|opus|amr|flac)$/i.test(f.name) ? 'audio' : 'video';

  function addFile(file, source) {
    const kind = source === 'recorder' ? 'audio' : kindOf(file);
    const li = document.createElement('li');
    li.className = 'file file--' + kind;
    const thumb = document.createElement('span');
    thumb.className = 'file__thumb';
    const url = URL.createObjectURL(file);
    if (kind === 'photo' && !/heic|heif/i.test(file.type + file.name)) {
      const img = document.createElement('img'); img.src = url; img.alt = ''; thumb.appendChild(img);
    } else thumb.textContent = kind === 'audio' ? '🎙' : kind === 'video' ? '▶' : '📷';
    const info = document.createElement('span');
    info.className = 'file__info';
    const name = document.createElement('span');
    name.className = 'file__name';
    name.textContent = source === 'recorder' ? 'Your voice memo' : file.name;
    const meta = document.createElement('span');
    meta.className = 'file__meta';
    meta.textContent = fmtSize(file.size);
    const bar = document.createElement('span');
    bar.className = 'file__bar';
    bar.innerHTML = '<span></span>';
    info.append(name, meta, bar);
    if (kind === 'audio') {
      const a = document.createElement('audio'); a.controls = true; a.preload = 'metadata'; a.src = url; a.className = 'file__audio';
      info.appendChild(a);
    }
    const actions = document.createElement('span');
    actions.className = 'file__actions';
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'linkish'; remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + name.textContent);
    actions.appendChild(remove);
    li.append(thumb, info, actions);
    list.appendChild(li);

    const entry = { li, kind, done: false, failed: false, removed: false, media: null, size: file.size, pct: 0 };
    files.push(entry);
    const status = text => { meta.textContent = fmtSize(file.size) + (text ? ' · ' + text : ''); };
    entry.item = uploader.add(file, {
      source,
      onProgress(p) { entry.pct = p; bar.firstChild.style.width = p + '%'; status(p < 100 ? `uploading ${p}%` : ''); updateProgress(); },
      onDone(media) {
        entry.done = true; entry.media = media; li.classList.add('is-done'); status('✓ added');
        if (kind === 'photo' && media && media.id) watchThumb(entry, thumb);
        updateProgress();
      },
      onError(msg, final) {
        entry.failed = true; li.classList.add('is-failed'); status('');
        let p = li.querySelector('.file__error');
        if (!p) { p = document.createElement('span'); p.className = 'file__error'; p.setAttribute('role', 'alert'); info.appendChild(p); }
        p.textContent = msg;
        if (!final) {
          const again = document.createElement('button');
          again.type = 'button'; again.className = 'linkish'; again.textContent = 'Try again';
          again.addEventListener('click', () => { entry.failed = false; li.classList.remove('is-failed'); p.remove(); again.remove(); entry.item.retry(); });
          actions.prepend(again);
        }
        updateProgress();
      }
    });
    remove.addEventListener('click', () => {
      entry.removed = true;
      if (entry.done && entry.media && !submitted) {
        fetch(`/api/drafts/media/${entry.media.id}/delete`, { method: 'POST', credentials: 'same-origin', headers: { 'X-Memorial': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ draft: draft && draft.id, draftToken: draft && draft.token }) }).catch(() => {});
      } else entry.item.cancel();
      URL.revokeObjectURL(url);
      li.remove();
      toggles(); updateProgress();
    });
    toggles();
  }

  // HEIC photos have no preview in most browsers: show the server's once it's made.
  function watchThumb(entry, thumb) {
    if (thumb.querySelector('img')) return;
    let tries = 0;
    const tick = async () => {
      if (++tries > 40 || entry.removed) return;
      try {
        const r = await fetch('/api/media-status', { method: 'POST', credentials: 'same-origin', headers: { 'X-Memorial': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: [entry.media.id], draft: draft && draft.id, draftToken: draft && draft.token }) });
        const d = await r.json();
        const m = d.media && d.media[entry.media.id];
        if (m && m.thumb) { const img = document.createElement('img'); img.alt = ''; img.src = m.thumb; thumb.textContent = ''; thumb.appendChild(img); return; }
        if (m && m.status === 'failed') return;
      } catch (e) {}
      setTimeout(tick, 3000);
    };
    setTimeout(tick, 2000);
  }

  const input = $('[data-files]');
  input.addEventListener('change', () => { Array.from(input.files).forEach(f => addFile(f, 'upload')); input.value = ''; });
  const drop = $('[data-drop]');
  ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('is-over'); }));
  drop.addEventListener('drop', e => { Array.from(e.dataTransfer.files || []).forEach(f => addFile(f, 'upload')); });

  /* ---------- the voice recorder ---------- */

  const rec = $('[data-recorder]');
  let recorder = null;
  if (rec && window.MemorialRecorder) {
    recorder = window.MemorialRecorder.attach(rec, { onFile: file => addFile(file, 'recorder') });
    window.MemorialRecorder.recover().then(file => {
      if (!file) return;
      addFile(file, 'recorder');
      savedNote.textContent = 'We found a voice memo you recorded earlier and added it below.';
    }).catch(() => {});
  }

  /* ---------- progress after sending ---------- */

  const thanks = $('[data-thanks]');
  const thanksUploads = $('[data-thanks-uploads]');
  const thanksBar = $('[data-thanks-progress]');
  function updateProgress() {
    if (!submitted) return;
    const live = files.filter(f => !f.removed);
    const going = live.filter(f => !f.done && !f.failed);
    const total = live.reduce((n, f) => n + f.size, 0) || 1;
    const sent = live.reduce((n, f) => n + (f.done ? f.size : f.size * f.pct / 100), 0);
    thanksBar.style.width = Math.round(sent / total * 100) + '%';
    if (!going.length) {
      const failed = live.filter(f => f.failed).length;
      thanksUploads.querySelector('p').innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = failed ? `${failed} ${failed === 1 ? "file didn't" : "files didn't"} make it.` : 'All your files arrived. You can close this page.';
      thanksUploads.querySelector('p').appendChild(strong);
      if (failed) thanksUploads.querySelector('p').append(' Tap "Try again" below, or add them later with your private link.');
      thanksUploads.classList.toggle('is-done', !failed);
    }
  }

  /* ---------- send ---------- */

  let submitted = false;
  function showError(msg, focusEl) {
    errorBox.textContent = msg; errorBox.hidden = false;
    (focusEl || errorBox).focus && (focusEl || errorBox).focus();
    if (!focusEl) errorBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    errorBox.hidden = true;
    const v = fieldValues();
    const live = files.filter(f => !f.removed && !f.failed);
    if (!v.name.trim()) return showError(admin ? 'Add their name.' : 'Please add your name.', form.querySelector('[name="name"]'));
    if (!v.relationship) return showError(admin ? `Say how they knew ${config.first}.` : `Please say how you knew ${config.first}.`, form.querySelector('[name="relationship"]'));
    if (!v.body.trim() && !v.link.trim() && !live.length) return showError('Write something, record a voice memo, or add a photo or video.', form.querySelector('[name="body"]'));
    const rights = form.querySelector('[name="rights"]');
    if (live.length && !rights.checked) return showError('Please tick the box about the rights to the photos and videos.', rights);
    if (recorder && rec.classList.contains('is-recording')) recorder.stop();
    const btn = $('[data-submit]');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const d = await getDraft();
      const body = Object.assign({}, v, { visibility: v.family ? 'family' : 'public', rights: rights.checked, draft: d.id, draftToken: d.token, ts: ts || d.ts,
        website: (form.querySelector('[name="website"]') || {}).value || '' });
      delete body.family;
      const r = await fetch('/api/entries', { method: 'POST', credentials: 'same-origin', headers: { 'X-Memorial': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || 'Something went wrong. Please try again.');
      submitted = true;
      try { localStorage.removeItem(SAVE_KEY); sessionStorage.removeItem(DRAFT_KEY); } catch (e2) {}
      form.hidden = true;
      thanks.hidden = false;
      const nameEl = thanks.querySelector('[data-thanks-name]');
      if (nameEl) nameEl.textContent = v.name.trim().split(/\s+/)[0];
      const urlEl = thanks.querySelector('[data-thanks-url]');
      if (urlEl) urlEl.value = out.manageUrl || '';
      const emailed = thanks.querySelector('[data-thanks-emailed]');
      if (emailed) emailed.hidden = !v.email;
      if (files.some(f => !f.removed && !f.done)) {
        thanksUploads.hidden = false;
        thanksUploads.appendChild(list);
        updateProgress();
      }
      thanks.focus();
      window.scrollTo({ top: root.offsetTop - 20, behavior: 'smooth' });
    } catch (err) {
      showError(err.message);
    } finally {
      btn.disabled = false; btn.textContent = admin ? 'Add this memory' : 'Share this memory';
    }
  });

  /* ---------- thank-you page buttons ---------- */

  thanks.addEventListener('click', e => {
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const inp = copy.parentElement.querySelector('input');
      (navigator.clipboard ? navigator.clipboard.writeText(inp.value) : Promise.reject()).catch(() => { inp.select(); document.execCommand('copy'); });
      copy.textContent = 'Copied';
      setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
    }
    if (e.target.closest('[data-share-another]')) {
      const keep = fieldValues();
      form.reset();
      restore({ name: keep.name, relationship: keep.relationship, email: keep.email });
      files.length = 0;
      list.innerHTML = '';
      listHome.parent.insertBefore(list, listHome.next);
      submitted = false;
      draft = null; draftReady = null;
      uploader = window.MemorialUploader.create({ draft: getDraft, onChange: updateProgress });
      getDraft().catch(() => {});
      thanks.hidden = true; thanksUploads.hidden = true; thanksUploads.classList.remove('is-done');
      form.hidden = false;
      showPrompt(); toggles();
      if (more) more.open = false;
      savedNote.textContent = '';
      form.querySelector('[name="body"]').focus();
    }
  });
})();
