/* A contributor's own page (/my/<private link>): edit, add files or a voice memo, remove files, take it down. */
(function () {
  'use strict';

  const root = document.querySelector('[data-my]');
  if (!root) return;
  const token = root.dataset.token;
  const config = JSON.parse((document.getElementById('share-config') || {}).textContent || '{}');
  let rightsGiven = !!config.rightsGiven;
  const post = (url, body) => window.memorialPost(url, body || {});
  const api = '/api/my/' + token;

  /* ---------- the words and choices ---------- */

  const form = root.querySelector('[data-my-form]');
  const note = root.querySelector('[data-my-note]');
  const err = form.querySelector('[data-form-error]');
  form.addEventListener('submit', e => {
    e.preventDefault();
    err.hidden = true; note.textContent = '';
    const body = {
      name: form.elements.namedItem('name').value, body: form.elements.namedItem('body').value,
      visibility: (form.querySelector('[name="visibility"]:checked') || {}).value || 'public',
      book: form.elements.namedItem('book').checked
    };
    const notify = form.elements.namedItem('notify'); if (notify) body.notify = notify.checked;
    const btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    post(api, body).then(d => {
      note.textContent = d.pending ? 'Saved. A moderator will look at your edit; until then the earlier version stays up.' : 'Saved.';
    }).catch(x => { err.textContent = x.message; err.hidden = false; }).finally(() => { btn.disabled = false; });
  });

  /* ---------- files already there ---------- */

  root.addEventListener('click', e => {
    const rm = e.target.closest('[data-my-remove]');
    if (!rm) return;
    if (!confirm('Remove this from your memory? It is deleted for good after a week.')) return;
    rm.disabled = true;
    post(`${api}/media/${rm.dataset.myRemove}/delete`).then(() => rm.closest('li').remove()).catch(x => { alert(x.message); rm.disabled = false; });
  });

  /* ---------- adding more ---------- */

  const list = root.querySelector('[data-file-list]');
  const rightsBox = root.querySelector('[data-rights] input');
  const uploader = window.MemorialUploader.create({ manage: token });
  rightsBox.addEventListener('change', () => {
    if (rightsBox.checked && !rightsGiven) post(api, { rights: true }).then(() => { rightsGiven = true; }).catch(() => {});
  });
  function needRights() {
    if (rightsGiven || rightsBox.checked) return false;
    rightsBox.closest('[data-rights]').hidden = false;
    rightsBox.focus();
    alert('First tick the box saying you have the right to share these.');
    return true;
  }

  function add(file, source) {
    const li = document.createElement('li');
    li.className = 'file';
    li.innerHTML = '<span class="file__thumb" aria-hidden="true"></span><span class="file__info"><span class="file__name"></span><span class="file__meta"></span><span class="file__bar"><span></span></span></span><span class="file__actions"></span>';
    li.querySelector('.file__thumb').textContent = source === 'recorder' || /^audio/.test(file.type) ? '🎙' : /^video/.test(file.type) ? '▶' : '📷';
    li.querySelector('.file__name').textContent = source === 'recorder' ? 'Your voice memo' : file.name;
    const meta = li.querySelector('.file__meta');
    list.appendChild(li);
    const item = uploader.add(file, {
      source,
      onProgress(p) { li.querySelector('.file__bar span').style.width = p + '%'; meta.textContent = p < 100 ? `uploading ${p}%` : ''; },
      onDone() { li.classList.add('is-done'); meta.textContent = '✓ added. It goes up with your memory once it has been prepared.'; },
      onError(msg, final) {
        li.classList.add('is-failed'); meta.textContent = msg;
        if (!final) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'linkish'; b.textContent = 'Try again';
          b.addEventListener('click', () => { li.classList.remove('is-failed'); b.remove(); item.retry(); });
          li.querySelector('.file__actions').appendChild(b);
        }
      }
    });
  }

  const input = root.querySelector('[data-files]');
  input.addEventListener('change', () => {
    if (needRights()) { input.value = ''; return; }
    Array.from(input.files).forEach(f => add(f, 'upload'));
    input.value = '';
  });
  const rec = root.querySelector('[data-recorder]');
  if (rec && window.MemorialRecorder) {
    window.MemorialRecorder.attach(rec, { onFile: f => { if (!needRights()) add(f, 'recorder'); } });
  }

  /* ---------- take it down ---------- */

  const wd = root.querySelector('[data-withdraw]');
  wd.addEventListener('click', () => {
    if (!confirm('Take your memory down from the site? This can\'t be undone from here.')) return;
    wd.disabled = true;
    post(api + '/withdraw').then(() => {
      root.innerHTML = '<h1>It\'s been taken down</h1><p>Your memory is off the site. Its files will be deleted for good in a week. Thank you for sharing it.</p><p><a class="btn" href="/">Back to the wall</a></p>';
    }).catch(x => { alert(x.message); wd.disabled = false; });
  });
})();
