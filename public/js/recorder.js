/*
 * Memorial voice memo recorder.
 *
 * Exposes window.MemorialRecorder = { supported, attach, recover }.
 *
 * - Records with MediaRecorder in 1 second slices and mirrors every slice to
 *   IndexedDB, so a crash, a closed tab or iOS killing the page does not lose
 *   the memo (see recover()).
 * - Stops and hands over what it has when the page is hidden (screen lock,
 *   phone call, app switch), because iOS silently suspends MediaRecorder then.
 * - Plain browser JS: no modules, no eval, no inline scripts (CSP friendly).
 */
(function () {
  'use strict';

  var DB_NAME = 'memorial-recorder';
  var DB_VERSION = 1;
  var STORE_CHUNKS = 'chunks';
  var STORE_SESSIONS = 'sessions';
  // A session touched this recently is probably live in another tab; leave it.
  var LIVE_SESSION_MS = 5000;
  var MIN_MS = 1000;
  var STOP_FALLBACK_MS = 4000;

  var MIME_CANDIDATES = [
    'audio/webm;codecs=opus',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/webm',
    'audio/ogg;codecs=opus'
  ];

  var MSG_UNSUPPORTED = "This browser can't record here. Record a voice memo with your phone's recorder app, then add it with the button below.";
  var MSG_SCREEN_LOCK = "We saved what you'd recorded when the screen locked. You can record another to continue.";
  var MSG_TOO_SHORT = 'That was too short to keep.';
  var MSG_INTERRUPTED = "The recording was interrupted, but we saved what you'd recorded. You can record another to continue.";

  // The one widget instance that is currently recording (only one at a time).
  var active = null;

  function noop() {}

  // ---------------------------------------------------------------- helpers

  function supported() {
    try {
      return !!(window.MediaRecorder &&
        navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === 'function');
    } catch (e) {
      return false;
    }
  }

  function pickMime() {
    try {
      if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
      for (var i = 0; i < MIME_CANDIDATES.length; i++) {
        if (MediaRecorder.isTypeSupported(MIME_CANDIDATES[i])) return MIME_CANDIDATES[i];
      }
    } catch (e) { /* fall through: let the browser choose */ }
    return '';
  }

  // Reduce any recorder mime ("audio/webm;codecs=opus") to a base type + extension.
  function normaliseMime(mime) {
    var m = String(mime || '').toLowerCase();
    if (m.indexOf('mp4') !== -1 || m.indexOf('aac') !== -1) return { type: 'audio/mp4', ext: 'm4a' };
    if (m.indexOf('ogg') !== -1) return { type: 'audio/ogg', ext: 'ogg' };
    return { type: 'audio/webm', ext: 'webm' };
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function makeFileName(date, ext) {
    return 'voice-memo-' + date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' +
      pad(date.getDate()) + '-' + pad(date.getHours()) + pad(date.getMinutes()) + '.' + ext;
  }

  function buildFile(chunks, mime, nameDate) {
    var info = normaliseMime(mime);
    var blob = new Blob(chunks, { type: info.type });
    var name = makeFileName(nameDate || new Date(), info.ext);
    try {
      return new File([blob], name, { type: info.type, lastModified: Date.now() });
    } catch (e) {
      // Very old browsers without a File constructor: decorate the blob.
      blob.name = name;
      blob.lastModified = Date.now();
      return blob;
    }
  }

  function clock(ms) {
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + pad(s % 60);
  }

  function spokenDuration(seconds) {
    var m = Math.floor(seconds / 60);
    var s = seconds % 60;
    var parts = [];
    if (m) parts.push(m + (m === 1 ? ' minute' : ' minutes'));
    if (s || !m) parts.push(s + (s === 1 ? ' second' : ' seconds'));
    return parts.join(' ');
  }

  function newId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function show(el, on) {
    if (!el) return;
    el.hidden = !on;
    el.style.display = on ? '' : 'none';
  }

  // Replace only the label text of the start button, keeping its dot span.
  function setButtonLabel(btn, text) {
    if (!btn) return;
    var node = null;
    for (var i = btn.childNodes.length - 1; i >= 0; i--) {
      var n = btn.childNodes[i];
      if (n.nodeType === 3 && /\S/.test(n.nodeValue)) { node = n; break; }
    }
    if (node) {
      node.nodeValue = ' ' + text;
    } else {
      btn.appendChild(document.createTextNode(' ' + text));
    }
  }

  function inAppBrowser() {
    try {
      return /FBAN|FBAV|Instagram|FB_IAB|Messenger/i.test(navigator.userAgent);
    } catch (e) {
      return false;
    }
  }

  function micMessage(err) {
    var name = err && err.name;
    var msg;
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      msg = "We couldn't find a microphone on this device. You can record a voice memo with your phone's recorder app and add it with the button below.";
    } else if (name === 'NotReadableError' || name === 'AbortError') {
      msg = "We couldn't start the microphone. Another app may be using it. Close other apps that are recording, then try again.";
    } else {
      msg = "We couldn't use your microphone. Please allow microphone access for this page when asked (you may need to check your browser's site settings), then try again. Or record with your phone's recorder app and add it with the button below.";
    }
    if (inAppBrowser()) msg += ' In Facebook or Instagram, tap ⋯ and choose Open in browser.';
    return msg;
  }

  // -------------------------------------------------------------- IndexedDB

  var dbPromise = null;

  // Resolves to an IDBDatabase, or null when IndexedDB is unavailable/fails.
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve) {
      try {
        if (!window.indexedDB) { resolve(null); return; }
        var req = window.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(STORE_CHUNKS)) db.createObjectStore(STORE_CHUNKS);
          if (!db.objectStoreNames.contains(STORE_SESSIONS)) db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
        };
        req.onsuccess = function () {
          var db = req.result;
          db.onversionchange = function () { try { db.close(); } catch (e) { /* ignore */ } dbPromise = null; };
          resolve(db);
        };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function txDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error); };
    });
  }

  function reqResult(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function chunkRange(sessionId) {
    return IDBKeyRange.bound([sessionId, 0], [sessionId, Infinity]);
  }

  // Store one chunk and refresh the session record. Never rejects.
  function saveChunk(session, seq, blob) {
    return openDB().then(function (db) {
      if (!db) return;
      var tx = db.transaction([STORE_CHUNKS, STORE_SESSIONS], 'readwrite');
      tx.objectStore(STORE_CHUNKS).put(blob, [session.id, seq]);
      tx.objectStore(STORE_SESSIONS).put({
        id: session.id,
        mime: session.mime,
        startedAt: session.startedAt,
        seconds: session.seconds,
        updatedAt: Date.now()
      });
      return txDone(tx);
    }).catch(noop);
  }

  // Remove a session and all of its chunks. Never rejects.
  function deleteSession(id) {
    return openDB().then(function (db) {
      if (!db) return;
      var tx = db.transaction([STORE_CHUNKS, STORE_SESSIONS], 'readwrite');
      tx.objectStore(STORE_CHUNKS).delete(chunkRange(id));
      tx.objectStore(STORE_SESSIONS).delete(id);
      return txDone(tx);
    }).catch(noop);
  }

  // Resolves to a File rebuilt from a leftover session, or null if none.
  function recover() {
    return openDB().then(function (db) {
      if (!db) return null;
      return reqResult(db.transaction(STORE_SESSIONS, 'readonly').objectStore(STORE_SESSIONS).getAll())
        .then(function (sessions) {
          sessions = (sessions || []).filter(function (s) {
            if (!s || !s.id) return false;
            if (active && active.sessionId && active.sessionId() === s.id) return false;
            return !(s.updatedAt && Date.now() - s.updatedAt < LIVE_SESSION_MS);
          });
          sessions.sort(function (a, b) { return (a.startedAt || 0) - (b.startedAt || 0); });
          return nextSession(db, sessions, 0);
        });
    }).catch(function () { return null; });
  }

  function nextSession(db, sessions, i) {
    if (i >= sessions.length) return Promise.resolve(null);
    var s = sessions[i];
    return reqResult(db.transaction(STORE_CHUNKS, 'readonly').objectStore(STORE_CHUNKS).getAll(chunkRange(s.id)))
      .then(function (blobs) {
        blobs = (blobs || []).filter(function (b) { return b && b.size > 0; });
        if (!blobs.length) {
          // Nothing worth keeping: tidy up and look at the next session.
          return deleteSession(s.id).then(function () { return nextSession(db, sessions, i + 1); });
        }
        var file = buildFile(blobs, s.mime, new Date(s.startedAt || Date.now()));
        return deleteSession(s.id).then(function () { return file; });
      });
  }

  // ----------------------------------------------------------------- widget

  function attach(rootEl, options) {
    if (!rootEl || rootEl.__memorialRecorder) return rootEl && rootEl.__memorialRecorder;
    options = options || {};
    var onFile = typeof options.onFile === 'function' ? options.onFile : noop;
    var maxSeconds = options.maxSeconds > 0 ? options.maxSeconds : 600;

    var startBtn = rootEl.querySelector('[data-rec-start]');
    var liveEl = rootEl.querySelector('[data-rec-live]');
    var timeEl = rootEl.querySelector('[data-rec-time]');
    var levelEl = rootEl.querySelector('[data-rec-level]');
    var pauseBtn = rootEl.querySelector('[data-rec-pause]');
    var stopBtn = rootEl.querySelector('[data-rec-stop]');
    var errorEl = rootEl.querySelector('[data-rec-error]');

    var reducedMotion = false;
    try {
      reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) { /* ignore */ }

    // Visually hidden live region for screen readers.
    var statusEl = document.createElement('span');
    statusEl.className = 'sr';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    rootEl.appendChild(statusEl);

    var cur = null;        // state of the recording in progress, if any
    var starting = false;  // waiting on the microphone prompt

    var api = {
      stop: function () { if (cur) requestStop(cur, ''); },
      sessionId: function () { return cur ? cur.id : null; }
    };
    rootEl.__memorialRecorder = api;

    // ---- UI helpers

    function announce(text) {
      statusEl.textContent = '';
      setTimeout(function () { statusEl.textContent = text; }, 30);
    }

    function showError(text) {
      if (!errorEl) return;
      errorEl.textContent = text;
      show(errorEl, !!text);
    }

    function setLevel(v) {
      if (levelEl) levelEl.style.transform = 'scaleX(' + v.toFixed(3) + ')';
    }

    function renderTime(c) {
      if (timeEl) timeEl.textContent = clock(elapsed(c));
    }

    function setUi(mode) { // 'idle' | 'recording' | 'paused' | 'stopping'
      var rec = mode === 'recording' || mode === 'paused' || mode === 'stopping';
      rootEl.classList.toggle('is-recording', rec);
      rootEl.classList.toggle('is-paused', mode === 'paused');
      show(startBtn, !rec);
      show(liveEl, rec);
      if (pauseBtn) {
        pauseBtn.textContent = mode === 'paused' ? 'Resume' : 'Pause';
        pauseBtn.disabled = mode === 'stopping';
      }
      if (stopBtn) stopBtn.disabled = mode === 'stopping';
      if (mode === 'idle') {
        setLevel(0);
        if (timeEl) timeEl.textContent = '0:00';
      }
    }

    function elapsed(c) {
      return c.acc + (c.segStart ? Date.now() - c.segStart : 0);
    }

    // ---- unsupported browsers

    if (!supported()) {
      show(startBtn, false);
      showError(MSG_UNSUPPORTED);
      return api;
    }
    if (pauseBtn && typeof MediaRecorder.prototype.pause !== 'function') show(pauseBtn, false);

    // ---- level meter

    function startMeter(c) {
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC || !levelEl) return;
        c.ctx = new AC();
        var src = c.ctx.createMediaStreamSource(c.stream);
        var analyser = c.ctx.createAnalyser();
        analyser.fftSize = 1024;
        src.connect(analyser); // deliberately not connected to speakers
        c.analyser = analyser;
        c.buf = new Uint8Array(analyser.fftSize);
        c.level = 0;
        c.lastMeter = -Infinity;
        if (c.ctx.state === 'suspended' && c.ctx.resume) c.ctx.resume().catch(noop);
        var frame = function (ts) {
          if (c.done || c.stopping) return;
          c.raf = window.requestAnimationFrame(frame);
          if (reducedMotion && ts - c.lastMeter < 250) return; // at most 4 updates a second
          c.lastMeter = ts;
          var target = 0;
          if (c.rec && c.rec.state === 'recording') {
            c.analyser.getByteTimeDomainData(c.buf);
            var sum = 0;
            for (var i = 0; i < c.buf.length; i++) {
              var v = (c.buf[i] - 128) / 128;
              sum += v * v;
            }
            target = Math.min(1, Math.sqrt(sum / c.buf.length) * 3); // speech RMS is small; boost
          }
          // Quick attack, slower release.
          c.level = target > c.level ? c.level + (target - c.level) * 0.5 : c.level * 0.85;
          setLevel(c.level);
        };
        c.raf = window.requestAnimationFrame(frame);
      } catch (e) {
        stopMeter(c);
      }
    }

    function stopMeter(c) {
      try { if (c.raf) window.cancelAnimationFrame(c.raf); } catch (e) { /* ignore */ }
      c.raf = 0;
      try { if (c.ctx && c.ctx.state !== 'closed') c.ctx.close().catch(noop); } catch (e) { /* ignore */ }
      c.ctx = null;
      c.analyser = null;
      setLevel(0);
    }

    // ---- wake lock

    function acquireWakeLock(c) {
      try {
        if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
        navigator.wakeLock.request('screen').then(function (lock) {
          if (c.done || c.stopping) { lock.release().catch(noop); } else { c.wake = lock; }
        }).catch(noop);
      } catch (e) { /* ignore */ }
    }

    function releaseWakeLock(c) {
      try { if (c.wake) c.wake.release().catch(noop); } catch (e) { /* ignore */ }
      c.wake = null;
    }

    // ---- recording lifecycle

    function onClickStart() {
      if (starting || cur) return;
      if (active && active !== api) return; // another widget is recording
      showError('');
      starting = true;
      if (startBtn) startBtn.disabled = true;

      var p;
      try {
        p = navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
      } catch (e) {
        p = Promise.reject(e);
      }
      p.then(function (stream) {
        starting = false;
        if (startBtn) startBtn.disabled = false;
        if (active && active !== api) { releaseStream(stream); return; }
        try {
          begin(stream);
        } catch (e) {
          releaseStream(stream);
          cur = null;
          active = null;
          setUi('idle');
          showError(micMessage(e));
        }
      }).catch(function (err) {
        starting = false;
        if (startBtn) startBtn.disabled = false;
        showError(micMessage(err));
      });
    }

    function releaseStream(stream) {
      try {
        stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* ignore */ } });
      } catch (e) { /* ignore */ }
    }

    function createRecorder(stream, mime) {
      var opts = { audioBitsPerSecond: 96000 };
      if (mime) opts.mimeType = mime;
      try { return new MediaRecorder(stream, opts); } catch (e1) { /* try simpler */ }
      try { return new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); } catch (e2) { /* simplest */ }
      return new MediaRecorder(stream);
    }

    function begin(stream) {
      var c = {
        id: newId(),
        stream: stream,
        rec: null,
        mime: '',
        chunks: [],
        seq: 0,
        acc: 0,            // recorded ms before the current running segment
        segStart: Date.now(),
        startedAt: Date.now(),
        chain: Promise.resolve(), // serialises IndexedDB writes
        timer: 0,
        fallback: 0,
        stopping: false,
        done: false,
        note: ''
      };

      c.rec = createRecorder(stream, pickMime());
      c.mime = c.rec.mimeType || '';

      c.rec.ondataavailable = function (ev) {
        if (!ev.data || !ev.data.size) return;
        var seq = c.seq++;
        c.chunks.push(ev.data);
        var session = { id: c.id, mime: c.mime, startedAt: c.startedAt, seconds: Math.floor(elapsed(c) / 1000) };
        c.chain = c.chain.then(function () { return saveChunk(session, seq, ev.data); });
      };
      c.rec.onstop = function () { finalize(c); };
      c.rec.onerror = function () { requestStop(c, 'error'); };

      // Mic taken away (call, unplugged headset): keep what we have.
      stream.getTracks().forEach(function (t) {
        t.onended = function () { requestStop(c, 'interrupted'); };
      });

      c.onHide = function () {
        if (c.stopping) return;
        if (!document.hidden && document.visibilityState !== 'hidden') return;
        requestStop(c, 'hidden');
      };
      c.onPageHide = function () { requestStop(c, 'hidden'); };
      document.addEventListener('visibilitychange', c.onHide);
      window.addEventListener('pagehide', c.onPageHide);

      cur = c;
      active = api;

      c.rec.start(1000);
      // Record the session up front so even a crash in the first second is tracked.
      c.chain = c.chain.then(function () {
        return openDB().then(function (db) {
          if (!db) return;
          var tx = db.transaction(STORE_SESSIONS, 'readwrite');
          tx.objectStore(STORE_SESSIONS).put({
            id: c.id, mime: c.mime, startedAt: c.startedAt, seconds: 0, updatedAt: Date.now()
          });
          return txDone(tx);
        }).catch(noop);
      });

      setUi('recording');
      renderTime(c);
      startMeter(c);
      acquireWakeLock(c);
      c.timer = window.setInterval(function () { tick(c); }, 250);
      announce('Recording');
    }

    function tick(c) {
      if (c.done || c.stopping) return;
      var ms = elapsed(c);
      if (timeEl) timeEl.textContent = clock(ms);
      if (ms >= maxSeconds * 1000) requestStop(c, 'limit');
    }

    function onClickPause() {
      var c = cur;
      if (!c || c.stopping || !c.rec) return;
      try {
        if (c.rec.state === 'recording') {
          c.rec.pause();
          c.acc = elapsed(c);
          c.segStart = 0;
          setUi('paused');
          announce('Paused');
        } else if (c.rec.state === 'paused') {
          c.rec.resume();
          c.segStart = Date.now();
          setUi('recording');
          announce('Recording');
        }
      } catch (e) { /* ignore: state unchanged */ }
    }

    function requestStop(c, note) {
      if (!c || c.stopping || c.done) return;
      c.stopping = true;
      c.note = note;
      c.acc = elapsed(c);
      c.segStart = 0;
      window.clearInterval(c.timer);
      stopMeter(c);
      releaseWakeLock(c);
      renderTime(c);
      setUi('stopping');
      // If the browser never delivers 'stop' (iOS suspension), finalize anyway.
      c.fallback = window.setTimeout(function () { finalize(c); }, STOP_FALLBACK_MS);
      try {
        if (c.rec && c.rec.state !== 'inactive') {
          c.rec.stop(); // fires a last dataavailable, then 'stop'
        } else {
          finalize(c);
        }
      } catch (e) {
        finalize(c);
      }
    }

    function finalize(c) {
      if (c.done) return;
      c.done = true;
      window.clearTimeout(c.fallback);
      window.clearInterval(c.timer);
      document.removeEventListener('visibilitychange', c.onHide);
      window.removeEventListener('pagehide', c.onPageHide);
      stopMeter(c);
      releaseWakeLock(c);
      releaseStream(c.stream);
      if (cur === c) cur = null;
      if (active === api) active = null;

      var ms = c.acc;
      var duration = Math.round(ms / 1000);
      var size = 0;
      c.chunks.forEach(function (b) { size += b.size; });

      setUi('idle');

      if (ms < MIN_MS || !size) {
        showError(MSG_TOO_SHORT);
        c.chain.then(function () { return deleteSession(c.id); });
        return;
      }

      var file = null;
      try {
        file = buildFile(c.chunks, c.rec && c.rec.mimeType ? c.rec.mimeType : c.mime, new Date());
      } catch (e) {
        file = null;
      }
      if (!file) {
        // Leave the IndexedDB copy in place so recover() can still find it.
        showError("Sorry, we couldn't save that recording. Please try again.");
        return;
      }

      setButtonLabel(startBtn, 'Record another voice memo');
      try {
        onFile(file, { duration: duration });
      } catch (e) { /* the caller's problem; we have still handed it over */ }
      announce('Recording saved: ' + spokenDuration(duration));

      if (c.note === 'hidden') showError(MSG_SCREEN_LOCK);
      else if (c.note === 'limit') showError(limitMessage());
      else if (c.note === 'error' || c.note === 'interrupted') showError(MSG_INTERRUPTED);

      // Only now that the file has been handed over is the safety copy disposable.
      c.chain.then(function () { return deleteSession(c.id); });
    }

    function limitMessage() {
      var label = maxSeconds >= 60 ? Math.round(maxSeconds / 60) + '-minute' : maxSeconds + '-second';
      return "That's the " + label + " limit. Your recording is saved; record another to keep going.";
    }

    // ---- wire up

    if (startBtn) startBtn.addEventListener('click', onClickStart);
    if (pauseBtn) pauseBtn.addEventListener('click', onClickPause);
    if (stopBtn) stopBtn.addEventListener('click', function () { if (cur) requestStop(cur, ''); });

    setUi('idle');
    return api;
  }

  window.MemorialRecorder = {
    supported: supported,
    attach: attach,
    recover: recover
  };
})();
