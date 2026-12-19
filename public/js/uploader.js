/* ==========================================================================
   Resumable chunked uploads (our own small protocol, see lib/uploads.js).

   const up = MemorialUploader.create({ draft: () => ({ id, token }) | Promise, manage: 'token' })
   const item = up.add(file, { source, onProgress(pct), onDone(media), onError(message, final) })
   item.cancel(); item.retry(); up.active(); up.whenIdle()

   Each chunk carries its SHA-256; the server checks it and builds the
   whole-file hash. Chunks start at 1 MB and grow to the server's maximum
   on a fast connection, shrink on a slow one. An upload's id is kept in
   localStorage (by name, size and date), so if the phone throws the tab
   away, picking the same file again carries on where it stopped.
   ========================================================================== */
(function () {
  'use strict';

  const MIN_CHUNK = 256 * 1024;
  const STORE = 'memorial-uploads';

  function remember() { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch (e) { return {}; } }
  function keep(map) { try { localStorage.setItem(STORE, JSON.stringify(map)); } catch (e) {} }
  const fileKey = (f, scope) => [scope, f.name, f.size, f.lastModified].join('|');

  async function sha256(buf) {
    if (!(window.crypto && crypto.subtle)) return '';
    const d = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(d), b => b.toString(16).padStart(2, '0')).join('');
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  function create(opts) {
    opts = opts || {};
    let draftPromise = null;
    const items = new Set();
    const idleWaiters = [];

    function getDraft() {
      if (opts.manage) return Promise.resolve(null);
      if (!draftPromise) draftPromise = Promise.resolve(opts.draft()).catch(e => { draftPromise = null; throw e; });
      return draftPromise;
    }

    async function headers(extra) {
      const h = Object.assign({ 'X-Memorial': '1' }, extra || {});
      if (opts.manage) h['X-Manage'] = opts.manage;
      else {
        const d = await getDraft();
        h['X-Draft'] = d.id;
        h['X-Draft-Token'] = d.token;
      }
      return h;
    }

    async function call(method, url, body, extra) {
      const h = await headers(extra);
      const init = { method, headers: h, credentials: 'same-origin' };
      if (body instanceof Blob || body instanceof ArrayBuffer) init.body = body;
      else if (body) { h['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
      let res;
      try { res = await fetch(url, init); }
      catch (e) { const err = new Error('offline'); err.network = true; throw err; }
      let data = {};
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) {
        const err = new Error(data.error || 'Something went wrong.');
        err.status = res.status; err.offset = data.offset; err.data = data;
        throw err;
      }
      return data;
    }

    function settle() {
      if (!active()) while (idleWaiters.length) idleWaiters.shift()();
      if (opts.onChange) opts.onChange();
    }
    function active() { let n = 0; items.forEach(i => { if (i.state === 'uploading' || i.state === 'waiting') n++; }); return n; }
    function whenIdle() { return active() ? new Promise(r => idleWaiters.push(r)) : Promise.resolve(); }

    function add(file, cb) {
      cb = cb || {};
      const item = { file, state: 'waiting', id: null, cancelled: false, media: null };
      items.add(item);

      async function run() {
        item.state = 'uploading';
        settle();
        const scope = opts.manage ? 'm:' + opts.manage.slice(0, 8) : 'd:' + ((await getDraft().catch(() => null)) || {}).id;
        const key = fileKey(file, scope);
        const saved = remember();
        let offset = 0, chunk = 1024 * 1024, maxChunk = 8 * 1024 * 1024, failures = 0;
        try {
          // Carry on an earlier upload of this same file, if the server still has it.
          if (saved[key]) {
            try {
              const st = await call('GET', '/api/uploads/' + saved[key]);
              if (st.done && st.media) { item.id = saved[key]; offset = file.size; }
              else { item.id = saved[key]; offset = st.offset; }
            } catch (e) { delete saved[key]; keep(saved); }
          }
          if (!item.id) {
            const st = await call('POST', '/api/uploads', { name: file.name, size: file.size, type: file.type, source: cb.source || 'upload' });
            item.id = st.id; chunk = st.chunk || chunk; maxChunk = st.maxChunk || maxChunk;
            const s2 = remember(); s2[key] = item.id; keep(s2);
          }
          while (offset < file.size) {
            if (item.cancelled) return;
            const end = Math.min(file.size, offset + chunk);
            const buf = await file.slice(offset, end).arrayBuffer();
            const sum = await sha256(buf);
            const t0 = Date.now();
            try {
              const r = await call('PUT', `/api/uploads/${item.id}?offset=${offset}`, buf, Object.assign({ 'Content-Type': 'application/octet-stream' }, sum ? { 'X-Chunk-SHA256': sum } : {}));
              offset = r.offset;
              failures = 0;
              const secs = (Date.now() - t0) / 1000;
              if (secs < 3 && chunk < maxChunk) chunk = Math.min(maxChunk, chunk * 2);
              else if (secs > 12 && chunk > MIN_CHUNK) chunk = Math.max(MIN_CHUNK, Math.floor(chunk / 2));
              if (cb.onProgress) cb.onProgress(Math.min(99, Math.floor(offset / file.size * 100)));
            } catch (e) {
              if (e.status === 409 && typeof e.offset === 'number') { offset = e.offset; await sleep(500); continue; }
              if (e.status === 422 && failures < 5) { failures++; continue; }
              if (e.status && e.status < 500 && e.status !== 408 && e.status !== 429) throw e;
              // The connection dropped or the server hiccuped: wait and try again, longer each time.
              failures++;
              if (failures > 8) throw Object.assign(new Error('The connection keeps dropping.'), { retryable: true });
              if (failures > 2 && chunk > MIN_CHUNK) chunk = Math.max(MIN_CHUNK, Math.floor(chunk / 2));
              await sleep(Math.min(30000, 1000 * Math.pow(2, failures)));
              try { const st = await call('GET', '/api/uploads/' + item.id); offset = st.offset; } catch (e2) {}
            }
          }
          let done;
          for (let tries = 0; ; tries++) {
            try { done = await call('POST', `/api/uploads/${item.id}/complete`); break; }
            catch (e) {
              if (e.network && tries < 6) { await sleep(2000 * (tries + 1)); continue; }
              if (e.status === 409 && typeof e.offset === 'number') { offset = e.offset; return run(); }
              throw e;
            }
          }
          const s3 = remember(); delete s3[key]; keep(s3);
          item.state = 'done';
          item.media = done.media;
          if (cb.onProgress) cb.onProgress(100);
          if (cb.onDone) cb.onDone(done.media);
        } catch (e) {
          if (item.cancelled) return;
          item.state = 'failed';
          const retryable = e.retryable || e.network || !e.status || e.status >= 500;
          if (!retryable) { const s4 = remember(); delete s4[key]; keep(s4); item.id = null; }
          if (cb.onError) cb.onError(e.network ? "The connection dropped. We'll keep what arrived: tap Try again." : e.message, !retryable);
        } finally {
          settle();
        }
      }

      item.retry = () => { if (item.state === 'failed') run(); };
      item.cancel = () => {
        item.cancelled = true;
        item.state = 'cancelled';
        items.delete(item);
        if (item.id) call('DELETE', '/api/uploads/' + item.id).catch(() => {});
        settle();
      };
      run();
      return item;
    }

    // Ask before leaving while something is still uploading.
    window.addEventListener('beforeunload', e => { if (active()) { e.preventDefault(); e.returnValue = ''; } });

    return { add, active, whenIdle, draft: getDraft };
  }

  window.MemorialUploader = { create };
})();
