/* The moderators' pages: queue, editor, people, settings, exports, health.
   Plain browser JS, no dependencies. The server renders the markup; this file
   only drives the data-* hooks in it. */
(function () {
  'use strict';

  var FALLBACK_ERROR = 'Something went wrong. Please try again.';
  var MB = 1024 * 1024;

  /* ---------- small helpers ---------- */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function reload() { window.location.reload(); }
  function refreshSection(form) {
    return fetch(window.location.pathname, { credentials: 'same-origin' }).then(function (r) { return r.text(); }).then(function (t) {
      var fresh = new DOMParser().parseFromString(t, 'text/html').getElementById(form.id);
      if (!fresh) return reload();
      form.innerHTML = fresh.innerHTML;
      say(formNote(form), 'Saved. It’s on the site now.');
      var b = $('button[type="submit"]', form); if (b) b.focus();
    });
  }
  function reduceMotion() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }

  function el(tag, props, children) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (k === 'text') n.textContent = props[k];
      else if (k === 'class') n.className = props[k];
      else n.setAttribute(k, props[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  // Delegated events: one listener per type, so rows and cards added later just work.
  function on(type, sel, fn) {
    document.addEventListener(type, function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest(sel) : null;
      if (t) fn(t, ev);
    });
  }

  /* ---------- status text ---------- */

  // The nearest role=status element for a control: look in each ancestor in turn.
  // If the markup has none, make one right after the control so the message is still announced.
  function noteFor(node, selectors) {
    var sel = selectors || '[data-note], [data-qstatus], [data-edit-note], [data-media-note]';
    for (var p = node.parentElement; p && p !== document.body; p = p.parentElement) {
      var f = p.querySelector(sel);
      if (f) return f;
    }
    if (!node._note) {
      node._note = el('span', { class: 'form-note', role: 'status' });
      node.insertAdjacentElement('afterend', node._note);
    }
    return node._note;
  }

  function say(note, text, isError) {
    if (!note) return;
    note.textContent = text || '';
    note.classList.toggle('form-error', !!isError);
  }

  // Shown (once) when the session has ended: any action would fail the same way.
  function showSignedOut() {
    if ($('[data-signed-out]')) return;
    var bar = el('div', { class: 'notice', role: 'alert', 'data-signed-out': '' }, [
      "You've been signed out. ", el('a', { href: '/admin/login?next=' + encodeURIComponent(location.pathname + location.search), text: 'Sign in again' }), '.'
    ]);
    var nav = $('.admin-nav');
    if (nav) nav.insertAdjacentElement('afterend', bar); else document.body.insertBefore(bar, document.body.firstChild);
  }

  /* ---------- API ---------- */

  function api(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: { 'X-Memorial': '1', 'Content-Type': 'application/json' } };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(url, opts).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (res.ok) return data || {};
        var err = new Error(res.status === 401 ? "You've been signed out." : (data && data.error) || FALLBACK_ERROR);
        err.status = res.status; err.data = data;
        if (res.status === 401) showSignedOut();
        throw err;
      });
    }, function () {
      throw new Error("Couldn't reach the site. Check your connection and try again.");
    });
  }

  // Run an async action with a button locked and its outcome shown in `note`.
  // Resolves the result, or undefined after showing the error. The button is always released.
  function run(btn, note, fn) {
    if (btn) btn.disabled = true;
    return Promise.resolve().then(fn).then(function (r) {
      if (btn) btn.disabled = false;
      return r;
    }, function (e) {
      if (btn) btn.disabled = false;
      say(note, e && e.message || FALLBACK_ERROR, true);
    });
  }

  /* ---------- 1. queue cards ---------- */

  var inEditor = !!$('[data-editor]');

  function cardsList() { return $$('[data-queue] [data-qcard]'); }

  function setCurrent(card, focus) {
    $$('.is-current').forEach(function (c) { c.classList.remove('is-current'); });
    if (!card) return;
    card.classList.add('is-current');
    if (focus) { card.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' }); card.focus({ preventScroll: true }); }
  }

  // Fade a card out, take it away, and hand focus to its neighbour.
  function removeCard(card) {
    var all = cardsList(), i = all.indexOf(card);
    var next = all[i + 1] || all[i - 1] || null;
    function finish() {
      card.remove();
      var target = next || $('[data-queue]') || $('.queue');
      if (target) {
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
        if (next) setCurrent(next, true); else target.focus();
      }
      if (!cardsList().length) {
        var q = $('[data-queue]');
        if (q) q.insertAdjacentElement('beforebegin', el('div', { class: 'empty', role: 'status' }, [el('p', { text: 'Nothing left here.' })]));
      }
    }
    if (reduceMotion()) return finish();
    card.style.transition = 'opacity .2s';
    card.style.opacity = '0';
    setTimeout(finish, 220);
  }

  var REMOVING = ['approve', 'hide', 'pending', 'restore', 'approve-edit', 'reject-edit'];

  on('click', '[data-act]', function (btn) {
    var holder = btn.closest('[data-qcard]');
    var ed = btn.closest('[data-editor]');
    var id = holder ? holder.dataset.qcard : ed && ed.dataset.editor;
    if (!id) return;
    var act = btn.dataset.act;
    var card = holder && holder.matches('article') ? holder : null;
    var note = noteFor(btn, '[data-qstatus]');
    run(btn, note, function () {
      return api('POST', '/admin/api/e/' + encodeURIComponent(id) + '/action', { action: act }).then(function () {
        if (inEditor) { reload(); return; }
        if (card && REMOVING.indexOf(act) >= 0) { removeCard(card); return; }
        if (act === 'feature' || act === 'unfeature') {
          var nowFeatured = act === 'feature';
          btn.dataset.act = nowFeatured ? 'unfeature' : 'feature';
          btn.textContent = nowFeatured ? 'Unfeature' : '★ Feature';
          say(note, nowFeatured ? 'Featured' : 'No longer featured');
        }
      });
    });
  });

  on('change', 'select[data-chapter]', function (sel) {
    var card = sel.closest('[data-qcard]');
    if (!card) return;
    var note = noteFor(sel, '[data-qstatus]');
    var title = sel.options[sel.selectedIndex].text;
    run(sel, note, function () {
      return api('POST', '/admin/api/e/' + encodeURIComponent(card.dataset.qcard) + '/action', { action: 'chapter', chapter: sel.value })
        .then(function () { say(note, 'Moved to ' + title); });
    }).then(function () { sel.focus(); });
  });

  /* ---------- 2. bulk ---------- */

  on('click', '[data-pick-all]', function (btn) {
    var boxes = $$('[data-pick]');
    var all = boxes.every(function (b) { return b.checked; });
    boxes.forEach(function (b) { b.checked = !all; });
    btn.textContent = all ? 'Select all' : 'Select none';
  });

  on('click', '[data-bulk="approve"]', function (btn) {
    var note = noteFor(btn, '[data-bulk-note]');
    var ids = $$('[data-pick]').filter(function (b) { return b.checked; }).map(function (b) { return b.dataset.pick; });
    if (!ids.length) { say(note, 'Tick the memories you want to approve first.', true); return; }
    if (!confirm('Approve ' + ids.length + (ids.length === 1 ? ' memory?' : ' memories?'))) return;
    run(btn, note, function () {
      return api('POST', '/admin/api/bulk', { action: 'approve', ids: ids }).then(function (r) {
        ids.forEach(function (id) {
          var c = $('[data-queue] [data-qcard="' + id + '"]');
          if (c) c.remove();
        });
        var left = cardsList();
        say(note, 'Approved ' + (r.n != null ? r.n : ids.length));
        if (left.length) setCurrent(left[0], true); else {
          var q = $('[data-queue]');
          if (q) q.insertAdjacentElement('beforebegin', el('div', { class: 'empty', role: 'status' }, [el('p', { text: 'Nothing waiting.' })]));
        }
      });
    });
  });

  /* ---------- 3. keyboard shortcuts (queue page only) ---------- */

  if ($('[data-queue]')) {
    setCurrent(cardsList()[0], false);

    document.addEventListener('focusin', function (ev) {
      var c = ev.target.closest && ev.target.closest('[data-queue] [data-qcard]');
      if (c && !c.classList.contains('is-current')) setCurrent(c, false);
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      var t = ev.target;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      var cards = cardsList();
      if (!cards.length) return;
      var cur = $('[data-queue] .is-current') || cards[0];
      var i = cards.indexOf(cur);
      function click(act) { var b = cur.querySelector('[data-act="' + act + '"]'); if (b && !b.disabled) b.click(); }
      switch (ev.key) {
        case 'j': setCurrent(cards[Math.min(i + 1, cards.length - 1)], true); break;
        case 'k': setCurrent(cards[Math.max(i - 1, 0)], true); break;
        case 'a': click('approve'); break;
        case 'h': click('hide'); break;
        case 'f': click('feature'); click('unfeature'); break;
        case 'e': window.location.href = '/admin/e/' + encodeURIComponent(cur.dataset.qcard); break;
        default: return;
      }
      ev.preventDefault();
    });
  }

  /* ---------- 4. requests ---------- */

  on('click', '[data-request-done]', function (btn) {
    var note = noteFor(btn);
    var card = btn.closest('.qcard');
    run(btn, note, function () {
      return api('POST', '/admin/api/requests/' + encodeURIComponent(btn.dataset.requestDone) + '/done').then(function () {
        if (!card) return;
        card.classList.add('qcard--done');
        var p = btn.closest('p');
        (p || btn).replaceWith(el('p', { class: 'muted', role: 'status', text: 'Marked done.' }));
        card.setAttribute('tabindex', '-1');
        card.focus();
      });
    });
  });

  /* ---------- 5. the editor ---------- */

  var editForm = $('[data-edit-form]');
  if (editForm) {
    var entryId = editForm.closest('[data-editor]').dataset.editor;
    var dirty = false;
    var errBox = $('[data-form-error]', editForm);
    var editNote = $('[data-edit-note]', editForm);

    editForm.addEventListener('input', function () { dirty = true; say(editNote, ''); });
    editForm.addEventListener('change', function () { dirty = true; });
    window.addEventListener('beforeunload', function (ev) {
      if (dirty) { ev.preventDefault(); ev.returnValue = ''; }
    });

    editForm.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var out = {};
      $$('input[name], select[name], textarea[name]', editForm).forEach(function (f) {
        if (f.disabled) return;
        if (f.type === 'radio') { if (f.checked) out[f.name] = f.value; }
        else if (f.type === 'checkbox') out[f.name] = f.checked;
        else out[f.name] = f.value;
      });
      var btn = $('button[type="submit"]', editForm);
      errBox.hidden = true; say(editNote, 'Saving…');
      run(btn, editNote, function () {
        return api('POST', '/admin/api/e/' + encodeURIComponent(entryId) + '/edit', out).then(function () {
          dirty = false;
          say(editNote, 'Saved');
        });
      }).then(function () {
        // run() wrote any error into the status line; move it to the alert box.
        if (editNote.classList.contains('form-error')) {
          errBox.textContent = editNote.textContent; errBox.hidden = false;
          say(editNote, '');
        }
      });
    });
  }

  /* ---------- 6. media list ---------- */

  var timers = {};   // "mediaId:field" -> timeout

  function mediaItem(node) { return node.closest('[data-media]'); }
  function mediaNote(item) { return $('[data-media-note]', item); }
  function mediaPost(item, body, btn) {
    var note = mediaNote(item);
    return run(btn, note, function () {
      return api('POST', '/admin/api/media/' + encodeURIComponent(item.dataset.media), body);
    });
  }

  function saveField(input) {
    var item = mediaItem(input), note = mediaNote(item), body = {};
    body[input.dataset.mediaField] = input.value;
    say(note, 'Saving…');
    return mediaPost(item, body).then(function (r) { if (r) say(note, 'Saved'); });
  }

  on('input', '[data-media-field]', function (input) {
    var key = mediaItem(input).dataset.media + ':' + input.dataset.mediaField;
    clearTimeout(timers[key]);
    timers[key] = setTimeout(function () { delete timers[key]; saveField(input); }, 600);
  });
  on('change', '[data-media-field]', function (input) {
    var key = mediaItem(input).dataset.media + ':' + input.dataset.mediaField;
    if (timers[key]) { clearTimeout(timers[key]); delete timers[key]; saveField(input); }
  });

  on('click', '[data-media-rotate]', function (btn) {
    mediaPost(mediaItem(btn), { rotate: Number(btn.dataset.mediaRotate) }, btn).then(function (r) { if (r) reload(); });
  });
  on('click', '[data-media-hide]', function (btn) {
    mediaPost(mediaItem(btn), { hidden: btn.dataset.mediaHide === '1' }, btn).then(function (r) { if (r) reload(); });
  });

  on('click', '[data-media-delete]', function (btn) {
    if (!confirm("Delete this file for good? It can't be brought back.")) return;
    var item = mediaItem(btn), note = mediaNote(item);
    var sibling = item.nextElementSibling || item.previousElementSibling;
    run(btn, note, function () {
      return api('POST', '/admin/api/media/' + encodeURIComponent(item.dataset.media) + '/delete').then(function () {
        item.remove();
        var target = sibling ? $('button, input, a', sibling) : $('[data-edit-form] input[name="name"]');
        if (target) target.focus();
      });
    });
  });

  on('click', '[data-media-retry]', function (btn) {
    var item = mediaItem(btn);
    run(btn, mediaNote(item), function () {
      return api('POST', '/admin/api/media/' + encodeURIComponent(item.dataset.media) + '/retry').then(reload);
    });
  });

  on('click', '[data-media-up]', function (btn) {
    var item = mediaItem(btn), list = item.closest('[data-media-list]'), prev = item.previousElementSibling;
    var note = mediaNote(item);
    if (!prev) { say(note, 'Already first'); return; }
    list.insertBefore(item, prev);
    btn.focus();
    var ids = $$('[data-media]', list).map(function (n) { return n.dataset.media; });
    run(btn, note, function () {
      return api('POST', '/admin/api/media-order', { entry: list.dataset.entry, ids: ids }).then(function () { say(note, 'Moved up'); });
    }).then(function () {
      // On failure put it back where it was.
      if (note.classList.contains('form-error')) { list.insertBefore(item, prev.nextElementSibling); btn.focus(); }
    });
  });

  /* ---------- 7. people ---------- */

  function formNote(form) { return $('[data-note]', form); }

  on('submit', 'form[data-invite]', function (form, ev) {
    ev.preventDefault();
    var note = formNote(form);
    say(note, 'Sending…');
    run($('button[type="submit"]', form), note, function () {
      return api('POST', '/admin/api/moderators', { email: form.elements.email.value.trim(), name: form.elements.name.value.trim(), role: form.elements.role.value }).then(reload);
    });
  });

  on('click', '[data-remove-mod]', function (btn) {
    var email = btn.dataset.removeMod;
    if (!confirm('Remove ' + email + ' as a moderator?')) return;
    run(btn, noteFor(btn), function () {
      return api('POST', '/admin/api/moderators/remove', { email: email }).then(reload);
    });
  });

  on('submit', 'form[data-me]', function (form, ev) {
    ev.preventDefault();
    var note = formNote(form), alerts = $('input[name="alerts"]:checked', form);
    run($('button[type="submit"]', form), note, function () {
      return api('POST', '/admin/api/me', { name: form.elements.name.value.trim(), alerts: alerts ? alerts.value : undefined })
        .then(function () { say(note, 'Saved'); });
    });
  });

  on('submit', 'form[data-token]', function (form, ev) {
    ev.preventDefault();
    var btn = $('button[type="submit"]', form), note = noteFor(btn);
    run(btn, note, function () {
      return api('POST', '/admin/api/tokens', { label: form.elements.label.value.trim() }).then(function (r) {
        var out = $('[data-token-out]', form), val = $('[data-token-value]', form);
        val.value = r.token;
        out.hidden = false;
        val.focus(); val.select();
        say(note, '');
      });
    });
  });

  on('click', '[data-revoke]', function (btn) {
    if (!confirm('Revoke this token? Anything using it will stop working.')) return;
    run(btn, noteFor(btn), function () {
      return api('POST', '/admin/api/tokens/' + encodeURIComponent(btn.dataset.revoke) + '/revoke').then(reload);
    });
  });

  /* ---------- 8. settings ---------- */

  var PLACEHOLDERS = { year: 'Year', text: 'What happened', title: 'Title', by: 'By', url: 'https://', label: 'Choice', short: 'After a name' };
  var SMALL = { year: 1, by: 1 };

  on('click', '[data-row-add]', function (btn) {
    var keys;
    try { keys = JSON.parse(btn.dataset.rowAdd); } catch (e) { return; }
    var rows = $('[data-rows]', btn.closest('form'));
    if (!rows) return;
    var li = el('li', { class: 'row row--item' });
    keys.forEach(function (k) {
      li.appendChild(el('input', { 'data-k': k, placeholder: PLACEHOLDERS[k] || k, 'aria-label': PLACEHOLDERS[k] || k, class: SMALL[k] ? 'row__small' : '' }));
    });
    li.appendChild(el('button', { type: 'button', class: 'linkish', 'data-row-del': '', text: 'Remove' }));
    rows.appendChild(li);
    li.querySelector('input').focus();
  });

  on('click', '[data-row-del]', function (btn) {
    var li = btn.closest('li'), rows = li.parentElement;
    var next = li.nextElementSibling || li.previousElementSibling;
    li.remove();
    var target = next ? $('input', next) : $('[data-row-add]', rows.closest('form'));
    if (target) target.focus();
  });

  on('click', '[data-move]', function (btn) {
    var li = btn.closest('li'), dir = Number(btn.dataset.move);
    var other = dir < 0 ? li.previousElementSibling : li.nextElementSibling;
    if (!other) return;
    if (dir < 0) li.parentElement.insertBefore(li, other); else li.parentElement.insertBefore(other, li);
    btn.focus();
  });

  /* ---------- arranging the book ---------- */

  var arrangeForm = $('[data-arrange-form]');
  var arrangeUnsaved = false;
  function arrangeMoved() { arrangeUnsaved = true; say($('[data-note]', arrangeForm), 'Not saved yet'); }
  if (arrangeForm) {
    arrangeForm.addEventListener('click', function (e) { if (e.target.closest('[data-move], [data-move-top]')) arrangeMoved(); });
    window.addEventListener('beforeunload', function (e) { if (arrangeUnsaved) { e.preventDefault(); e.returnValue = ''; } });
  }
  on('click', '[data-move-top]', function (btn) {
    var li = btn.closest('li');
    li.parentElement.insertBefore(li, li.parentElement.firstElementChild);
    btn.focus();
  });
  on('submit', 'form[data-arrange-form]', function (form, ev) {
    ev.preventDefault();
    var note = $('[data-note]', form);
    say(note, 'Saving…');
    run($('button[type="submit"]', form), note, function () {
      var ids = $$('li[data-id]', form).map(function (li) { return li.dataset.id; });
      return api('POST', '/admin/api/book-arrange', { ids: ids }).then(function () {
        arrangeUnsaved = false;
        say(note, 'Saved. The book uses this order now.');
      });
    });
  });

  // Build the request body from just this form's own fields.
  function settingsBody(form) {
    var out = {};
    if (form.dataset.list) {
      out[form.dataset.list] = $$('[data-rows] > li', form).map(function (li) {
        var row = {};
        $$('[data-k]', li).forEach(function (i) { row[i.dataset.k] = i.value.trim(); });
        return row;
      });
    } else if (form.hasAttribute('data-chapters')) {
      var rows = $$('[data-chapter-rows] > li', form);
      out.chapter_order = rows.map(function (li) { return li.dataset.key; });
      out.chapter_titles = {};
      rows.forEach(function (li) { out.chapter_titles[li.dataset.key] = $('input', li).value.trim(); });
    } else if (form.hasAttribute('data-limits')) {
      out.limits = {};
      $$('input[name]', form).forEach(function (i) { out.limits[i.name] = Number(i.value); });
    } else {
      $$('input[name], textarea[name], select[name]', form).forEach(function (f) {
        if (f.disabled || f.type === 'file' || f.type === 'submit' || f.type === 'button') return;
        if (f.type === 'radio') { if (f.checked) out[f.name] = f.value; return; }
        if (f.type === 'checkbox') { out[f.name] = f.checked; return; }
        if (f.hasAttribute('data-optional') && f.value === '') return;
        out[f.name] = f.value;
      });
    }
    return out;
  }

  // Each settings section saves on its own: warn before leaving the page with a section unsaved.
  var unsaved = new Set();
  function markUnsaved(t) { var f = t && t.type !== 'file' && t.closest && t.closest('form[data-settings-form]'); if (f) { unsaved.add(f); say(formNote(f), 'Not saved yet'); } }
  document.addEventListener('input', function (e) { markUnsaved(e.target); });
  document.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('[data-row-add], [data-row-del], [data-move]')) markUnsaved(e.target); });
  window.addEventListener('beforeunload', function (e) { if (unsaved.size) { e.preventDefault(); e.returnValue = ''; } });

  on('submit', 'form[data-settings-form]', function (form, ev) {
    ev.preventDefault();
    var note = formNote(form);
    say(note, 'Saving…');
    run($('button[type="submit"]', form), note, function () {
      return api('POST', '/admin/api/settings', settingsBody(form)).then(function (r) {
        unsaved.delete(form);
        if (form.dataset.next) { window.location.href = form.dataset.next; return; }
        say(note, 'Saved. It’s on the site now.');
        // An on/off section shows its new state: fetch the page again and swap in just this section,
        // so unsaved edits in other sections stay put (a reload would ask to leave the page).
        if (form.hasAttribute('data-reload')) return refreshSection(form);
        if (r.changed && r.changed.indexOf('family_passcode') >= 0) {
          var p = form.elements.family_passcode;
          if (p) p.value = '';
        }
      });
    });
  });

  /* ---------- 9. exports ---------- */

  var exportsRoot = $('[data-exports]');
  var KIND = { originals: 'Originals', archive: 'Preservation archive', epub: 'Ebook (EPUB)' };
  var exportSig = '', pollTimer = null;

  function isBusy(x) { return x.status === 'queued' || x.status === 'running'; }

  function when(t) {
    var d = new Date(t);
    return isNaN(d) ? '' : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  }

  function renderExport(x) {
    var li = el('li', { class: 'export-item', 'data-export-id': x.id, 'data-status': x.status });
    li.appendChild(el('strong', { text: KIND[x.kind] || x.kind }));
    var meta = (x.kind !== 'originals' && x.edition ? ' · ' + x.edition : '') + ' · ';
    li.appendChild(document.createTextNode(meta));
    li.appendChild(el('span', { class: 'muted', text: when(x.created_at) + (x.created_by ? ' by ' + x.created_by : '') }));
    if (x.status === 'done') {
      var ul = el('ul');
      (x.files || []).forEach(function (f) {
        ul.appendChild(el('li', {}, [
          el('a', { href: '/admin/exports/' + encodeURIComponent(x.id) + '/' + encodeURIComponent(f.name), text: f.name }), ' ',
          el('span', { class: 'muted', text: Math.round((f.bytes || 0) / MB) + ' MB' })
        ]));
      });
      li.appendChild(ul);
    } else if (x.status === 'failed') {
      li.appendChild(document.createTextNode(' · '));
      li.appendChild(el('span', { class: 'pill pill--warn', text: 'failed' }));
      li.appendChild(document.createTextNode(' '));
      li.appendChild(el('span', { class: 'muted', text: x.error || '' }));
    } else {
      li.appendChild(document.createTextNode(' · '));
      li.appendChild(el('span', { class: 'pill', text: x.status + (x.progress ? ' ' + x.progress.done + '/' + x.progress.total : '') }));
    }
    li.appendChild(document.createTextNode(' '));
    li.appendChild(el('button', { type: 'button', class: 'linkish', 'data-export-delete': x.id, text: 'Delete' }));
    return li;
  }

  function renderExports(list) {
    var box = $('[data-export-list]', exportsRoot);
    var sig = JSON.stringify(list);
    if (sig === exportSig) return;
    exportSig = sig;
    var hadFocus = box.contains(document.activeElement) ? document.activeElement.dataset.exportDelete : null;
    box.textContent = '';
    list.forEach(function (x) { box.appendChild(renderExport(x)); });
    if (hadFocus) { var b = $('[data-export-delete="' + hadFocus + '"]', box); if (b) b.focus(); }
  }

  function poll() {
    clearTimeout(pollTimer);
    pollTimer = null;
    api('GET', '/admin/api/exports').then(function (r) {
      renderExports(r.exports || []);
      if ((r.exports || []).some(isBusy)) pollTimer = setTimeout(poll, 4000);
    }, function (e) {
      if (e.status !== 401) pollTimer = setTimeout(poll, 4000);   // a blip: keep trying
    });
  }

  if (exportsRoot) {
    exportSig = null;
    if ($$('[data-export-list] [data-status="queued"], [data-export-list] [data-status="running"]', exportsRoot).length) pollTimer = setTimeout(poll, 4000);
  }

  on('click', '[data-export]', function (btn) {
    var body = { kind: btn.dataset.export };
    if (btn.dataset.edition) body.edition = btn.dataset.edition;
    var note = noteFor(btn);
    run(btn, note, function () {
      return api('POST', '/admin/api/exports', body).then(function () { say(note, 'Started. It will appear below.'); poll(); });
    });
  });

  on('click', '[data-export-delete]', function (btn) {
    if (!confirm('Delete this export and its files?')) return;
    var li = btn.closest('li'), note = noteFor(btn);
    var next = li.nextElementSibling || li.previousElementSibling;
    run(btn, note, function () {
      return api('POST', '/admin/api/exports/' + encodeURIComponent(btn.dataset.exportDelete) + '/delete').then(function () {
        li.remove();
        exportSig = null;
        var t = next ? $('button, a', next) : $('[data-export]');
        if (t) t.focus();
      });
    });
  });

  on('click', '[data-notify-send]', function (btn) {
    var form = btn.closest('[data-notify-form]');
    var note = $('[data-note]', form);
    var m = /\d+/.exec($('p', form).textContent);
    var n = m ? Number(m[0]) : 0;
    var message = $('[name="message"]', form).value.trim();
    if (!message) { say(note, 'Write the message first.', true); return; }
    if (!confirm('Email this message to ' + n + (n === 1 ? ' person?' : ' people?') + ' It cannot be undone.')) return;
    say(note, 'Sending…');
    run(btn, note, function () {
      return api('POST', '/admin/api/notify-book', { message: message, link: $('[name="link"]', form).value.trim() }).then(function (r) {
        say(note, 'Sent to ' + r.sent + ' of ' + r.of);
      });
    });
  });

  /* ---------- 10. health ---------- */

  on('click', '[data-backup-now]', function (btn) {
    var note = noteFor(btn);
    say(note, 'Backing up…');
    run(btn, note, function () {
      return api('POST', '/admin/api/backup-now').then(function () { say(note, 'Backup made. Reload to see it listed.'); });
    });
  });

  on('click', '[data-job-retry]', function (btn) {
    run(btn, noteFor(btn), function () {
      return api('POST', '/admin/api/jobs/' + encodeURIComponent(btn.dataset.jobRetry) + '/retry').then(reload);
    });
  });

  /* ---------- 11. copy buttons ---------- */

  on('click', '[data-copy]', function (btn) {
    var input = btn.previousElementSibling && /^(INPUT|TEXTAREA)$/.test(btn.previousElementSibling.tagName)
      ? btn.previousElementSibling : $('input, textarea', btn.parentElement);
    if (!input) return;
    var label = btn.dataset.label || btn.textContent;
    btn.dataset.label = label;
    function done(ok) {
      btn.textContent = ok ? 'Copied' : 'Press Ctrl+C to copy';
      clearTimeout(btn._t);
      btn._t = setTimeout(function () { btn.textContent = label; }, 2000);
    }
    function fallback() {
      input.focus(); input.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
      done(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(input.value).then(function () { done(true); }, fallback);
    else fallback();
  });

  /* ---------- 12. uploads: portrait and book PDF ---------- */

  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // One raw request to the upload API. Resolves { status, ok, data }; rejects only on a network failure.
  function rawFetch(method, url, headers, body) {
    return fetch(url, { method: method, credentials: 'same-origin', headers: headers, body: body }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, ok: res.ok, data: data || {} }; });
    });
  }

  // Minimal chunked, resumable uploader (used when window.MemorialUploader isn't there).
  function inlineUpload(file, purpose, cb) {
    var hdr, uid, size = file.size, offset = 0, chunk = MB, fails = 0;
    function fail(msg) { throw new Error(msg || FALLBACK_ERROR); }
    function step() {
      if (offset >= size) return Promise.resolve();
      return file.slice(offset, offset + chunk).arrayBuffer().then(function (buf) {
        return crypto.subtle.digest('SHA-256', buf).then(function (h) {
          var headers = Object.assign({ 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': hex(h) }, hdr);
          return rawFetch('PUT', '/api/uploads/' + uid + '?offset=' + offset, headers, buf);
        });
      }).then(function (r) {
        if (r.ok) { fails = 0; offset = r.data.offset; cb.onProgress(Math.min(99, Math.floor(offset / size * 100))); return step(); }
        if (r.status === 409 && r.data.offset != null && ++fails < 8) { offset = r.data.offset; return step(); }
        if ((r.status === 429 || r.status >= 500 || r.status === 422) && ++fails < 6) return wait(1000 * fails).then(step);
        if (r.status === 401) showSignedOut();
        return fail(r.data.error);
      }, function () {
        if (++fails < 6) return wait(1000 * fails).then(step);
        return fail("The connection dropped. Check it and try again.");
      });
    }
    return api('POST', '/admin/api/drafts', { purpose: purpose }).then(function (d) {
      hdr = { 'X-Memorial': '1', 'X-Draft': d.id, 'X-Draft-Token': d.token };
      return rawFetch('POST', '/api/uploads', Object.assign({ 'Content-Type': 'application/json' }, hdr),
        JSON.stringify({ name: file.name, size: size, type: file.type || '' }));
    }).then(function (r) {
      if (!r.ok) return fail(r.data.error);
      uid = r.data.id; offset = r.data.offset || 0;
      chunk = Math.min(r.data.maxChunk || 8 * MB, Math.max(r.data.chunk || MB, 4 * MB));
      return step();
    }).then(function () {
      return rawFetch('POST', '/api/uploads/' + uid + '/complete', Object.assign({ 'Content-Type': 'application/json' }, hdr), '{}');
    }).then(function (r) {
      if (!r.ok || !r.data.media) return fail(r.data.error);
      cb.onDone(r.data.media);
    }).catch(function (e) { cb.onError(e && e.message || FALLBACK_ERROR); });
  }

  // Prefer the shared uploader when the page has loaded it; fall back to the inline one.
  function uploadFile(file, purpose, cb) {
    var U = window.MemorialUploader;
    if (U && typeof U.create === 'function') {
      try {
        var up = U.create({ draft: function () { return api('POST', '/admin/api/drafts', { purpose: purpose }); } });
        if (up && typeof up.add === 'function') { up.add(file, cb); return; }
      } catch (e) { /* fall through to the inline uploader */ }
    }
    inlineUpload(file, purpose, cb);
  }

  function wireUpload(selector, purpose, noteSel, saveUrl, doneText) {
    on('change', selector, function (input) {
      var file = input.files && input.files[0];
      if (!file) return;
      var note = $(noteSel);
      input.disabled = true;
      say(note, 'Uploading… 0%');
      function release() { input.disabled = false; input.value = ''; }
      uploadFile(file, purpose, {
        onProgress: function (pct) { say(note, 'Uploading… ' + Math.round(pct) + '%'); },
        onError: function (msg) { release(); say(note, msg || FALLBACK_ERROR, true); },
        onDone: function (m) {
          say(note, 'Saving…');
          api('POST', saveUrl, { media: m.id }).then(function () {
            // Photos are resized on the server first: reload once it's ready, so the new picture shows.
            if (purpose !== 'portrait') { say(note, doneText); return reload(); }
            say(note, 'Saved. Getting it ready for the site…');
            var tries = 0;
            (function check() {
              api('POST', '/api/media-status', { ids: [m.id] }).then(function (r) {
                var s = r.media && r.media[m.id];
                if (s && s.status === 'failed') { release(); return say(note, "That picture couldn't be read. Try a JPEG or PNG.", true); }
                // On the setup page, show it in place: a reload would lose what's been typed so far.
                var box = s && s.status === 'ready' && $('form[data-next] .portrait-set__img');
                if (box) { release(); box.textContent = ''; box.appendChild(el('img', { src: s.thumb, alt: 'Current portrait' })); return say(note, doneText); }
                if ((s && s.status === 'ready') || ++tries > 60) { say(note, doneText); return reload(); }
                setTimeout(check, 1000);
              }, function () { if (++tries > 60) reload(); else setTimeout(check, 1000); });
            })();
          }, function (e) {
            release(); say(note, e.message, true);
          });
        }
      });
    });
  }
  wireUpload('[data-portrait-file]', 'portrait', '[data-portrait-note]', '/admin/api/portrait', 'Portrait saved.');
  wireUpload('[data-pdf-file]', 'bookpdf', '[data-pdf-note]', '/admin/api/book-pdf', 'PDF saved.');

  /* ---------- 13. auto-growing textareas ---------- */

  function grow(t) {
    t.style.height = 'auto';
    t.style.height = (t.scrollHeight + 2) + 'px';
  }
  on('input', 'textarea[data-autogrow]', grow);
  $$('textarea[data-autogrow]').forEach(grow);
  window.addEventListener('load', function () { $$('textarea[data-autogrow]').forEach(grow); });
})();
