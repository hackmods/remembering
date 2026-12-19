/* ==========================================================================
   The off-box copy: every original photo, video and voice memo, and each
   night's database, go to an S3-compatible bucket (Amazon S3,
   DigitalOcean Spaces, Backblaze B2 and others). Signed by hand with AWS
   Signature V4 over fetch, no SDK. Multipart uploads for big videos, HEAD for
   the weekly "is it still there?", DELETE for a withdrawn memory.

   Use a bucket of its own with versioning on and NO lifecycle expiry rule:
   each original goes up once, so an expiry rule would silently lose it.

   Env: BACKUP_S3_ENDPOINT (region host only, e.g. https://tor1.digitaloceanspaces.com),
        BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY,
        BACKUP_S3_REGION (optional), BACKUP_S3_PREFIX (default memorial/)
   ========================================================================== */

'use strict';

const fs = require('fs');
const crypto = require('crypto');
const { Readable } = require('stream');

const MB = 1024 * 1024;
const SINGLE_PUT_MAX = 200 * MB;
const PART_SIZE = 64 * MB;
const EMPTY_HASH = crypto.createHash('sha256').update('').digest('hex');

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest();

function uriEncode(s, keepSlash) {
  return encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(keepSlash ? /%2F/g : /$^/, '/');
}

function signV4({ method, url, region, service, accessKeyId, secretAccessKey, headers, payloadHash, now }) {
  const u = new URL(url);
  const amzDate = new Date(now || Date.now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const all = Object.assign({}, headers, { host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash });
  const names = Object.keys(all).map(k => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]));
  const query = [...u.searchParams].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)
    .map(([k, v]) => k + '=' + v).join('&');
  const canonical = [
    method, uriEncode(decodeURIComponent(u.pathname), true) || '/', query,
    names.map(n => n + ':' + lower[n] + '\n').join(''), names.join(';'), payloadHash
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  const out = Object.assign({}, headers, { 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash });
  out.Authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
  return out;
}

function settings(env) {
  const endpoint = String(env.BACKUP_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = String(env.BACKUP_S3_BUCKET || '').trim();
  const accessKeyId = String(env.BACKUP_S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = String(env.BACKUP_S3_SECRET_ACCESS_KEY || '').trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  let host;
  try { host = new URL(endpoint).host; } catch (e) { return { problem: "BACKUP_S3_ENDPOINT isn't a URL." }; }
  if (host.startsWith(bucket + '.')) return { problem: 'BACKUP_S3_ENDPOINT has the bucket in it. Use the region host only, e.g. https://tor1.digitaloceanspaces.com.' };
  const spaces = /^([a-z0-9-]+)\.digitaloceanspaces\.com$/.exec(host);
  const region = String(env.BACKUP_S3_REGION || '').trim() || (spaces ? spaces[1] : 'us-east-1');
  let prefix = String(env.BACKUP_S3_PREFIX == null ? 'memorial/' : env.BACKUP_S3_PREFIX).trim().replace(/^\/+/, '');
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  return { endpoint, bucket, accessKeyId, secretAccessKey, region, prefix };
}

function readPart(file, start, length) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    fs.createReadStream(file, { start, end: start + length - 1 }).on('data', c => chunks.push(c)).on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
}

module.exports = function createOffsite(opts) {
  const s = settings(opts.env || {});
  const doFetch = opts.fetch || globalThis.fetch;
  const log = opts.log || console;
  const now = opts.now || Date.now;
  if (s && s.problem) log.warn('[offsite] ' + s.problem + ' Off-box copies are off.');
  const on = !!(s && !s.problem);
  const status = { on, lastOk: null, lastError: null, lastErrorAt: null };

  const urlFor = (key, query) => `${s.endpoint}/${s.bucket}/${uriEncode(key, true)}${query ? '?' + query : ''}`;

  async function request(method, key, { query, headers, body, payloadHash, timeoutMs } = {}) {
    const url = urlFor(key, query);
    const signed = signV4({ method, url, region: s.region, service: 's3', accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey,
      headers: headers || {}, payloadHash: payloadHash || EMPTY_HASH });
    const init = { method, headers: signed, signal: AbortSignal.timeout(timeoutMs || 600000) };
    if (body !== undefined) { init.body = body; if (body && typeof body.getReader === 'function') init.duplex = 'half'; }
    const res = await doFetch(url, init);
    return res;
  }

  async function check(res, what) {
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    const code = (/<Code>([\w.-]{1,64})<\/Code>/.exec(text) || [])[1];
    throw Object.assign(new Error(`${what} answered ${res.status}: ${text.slice(0, 300)}`), { brief: `answered ${res.status}${code ? ' ' + code : ''}`, status: res.status });
  }

  function ok() { status.lastOk = new Date(now()).toISOString(); status.lastError = null; status.lastErrorAt = null; }
  function failed(e) { status.lastError = e.brief || 'could not reach the bucket'; status.lastErrorAt = new Date(now()).toISOString(); }

  async function putBuffer(key, buf, contentType) {
    try {
      await check(await request('PUT', key, { headers: { 'content-type': contentType, 'content-length': String(buf.length) }, body: buf, payloadHash: sha256(buf) }), 'upload of ' + key);
      ok();
    } catch (e) { failed(e); throw e; }
  }

  // A file from disk: one streamed PUT when small, a multipart upload (64 MB parts) when big.
  async function putFile(key, file, { size, sha, contentType }) {
    try {
      if (size <= SINGLE_PUT_MAX) {
        const hash = sha || await hashFile(file);
        await check(await request('PUT', key, {
          headers: { 'content-type': contentType, 'content-length': String(size) },
          body: Readable.toWeb(fs.createReadStream(file)), payloadHash: hash, timeoutMs: 1800000
        }), 'upload of ' + key);
      } else {
        await multipart(key, file, size, contentType);
      }
      ok();
    } catch (e) { failed(e); throw e; }
  }

  async function multipart(key, file, size, contentType) {
    const created = await check(await request('POST', key, { query: 'uploads=', headers: { 'content-type': contentType } }), 'start of ' + key);
    const uploadId = (/<UploadId>([^<]+)<\/UploadId>/.exec(await created.text()) || [])[1];
    if (!uploadId) throw new Error('The bucket gave no upload id for ' + key);
    const parts = [];
    try {
      for (let n = 1, start = 0; start < size; n++, start += PART_SIZE) {
        const len = Math.min(PART_SIZE, size - start);
        const buf = await readPart(file, start, len);
        let res, tries = 0;
        for (;;) {
          try {
            res = await check(await request('PUT', key, { query: `partNumber=${n}&uploadId=${encodeURIComponent(uploadId)}`,
              headers: { 'content-length': String(len) }, body: buf, payloadHash: sha256(buf), timeoutMs: 900000 }), `part ${n} of ${key}`);
            break;
          } catch (e) { if (++tries >= 3) throw e; await new Promise(r => setTimeout(r, 5000 * tries)); }
        }
        parts.push({ n, etag: res.headers.get('etag') });
      }
      const xml = `<CompleteMultipartUpload>${parts.map(p => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
      const body = Buffer.from(xml);
      const done = await check(await request('POST', key, { query: `uploadId=${encodeURIComponent(uploadId)}`,
        headers: { 'content-type': 'application/xml', 'content-length': String(body.length) }, body, payloadHash: sha256(body) }), 'finish of ' + key);
      const text = await done.text();
      if (/<Error>/.test(text)) throw new Error('The bucket refused to finish ' + key + ': ' + text.slice(0, 200));
    } catch (e) {
      try { await request('DELETE', key, { query: `uploadId=${encodeURIComponent(uploadId)}` }); } catch (x) {}
      throw e;
    }
  }

  // { size } when the object is there, null when it isn't.
  async function head(key) {
    const res = await request('HEAD', key, { timeoutMs: 60000 });
    if (res.status === 404) return null;
    await check(res, 'check of ' + key);
    return { size: Number(res.headers.get('content-length')) };
  }

  async function remove(key) {
    const res = await request('DELETE', key, { timeoutMs: 60000 });
    if (res.status !== 404) await check(res, 'delete of ' + key);
  }

  // For a one-off script: make the bucket and turn versioning on.
  async function makeBucket() {
    const url = `${s.endpoint}/${s.bucket}`;
    const sign = (method, query, body) => {
      const u = query ? url + '?' + query : url;
      const h = signV4({ method, url: u, region: s.region, service: 's3', accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey,
        headers: body ? { 'content-length': String(body.length), 'content-type': 'application/xml' } : {}, payloadHash: body ? sha256(body) : EMPTY_HASH });
      return doFetch(u, { method, headers: h, body });
    };
    const made = await sign('PUT', '', undefined);
    if (!made.ok && made.status !== 409) await check(made, 'create of bucket');
    const v = Buffer.from('<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>');
    await check(await sign('PUT', 'versioning=', v), 'versioning of bucket');
    return true;
  }

  function hashFile(file) {
    return new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      fs.createReadStream(file).on('data', c => h.update(c)).on('error', reject).on('end', () => resolve(h.digest('hex')));
    });
  }

  const keys = {
    media: (m) => `${s.prefix}media/${m.id}/original.${m.ext || 'bin'}`,
    db: (name) => `${s.prefix}db/${name}.gz`
  };

  return { on, status, putBuffer, putFile, head, remove, makeBucket, hashFile, keys, settings: s };
};

Object.assign(module.exports, { signV4, settings, uriEncode, SINGLE_PUT_MAX, PART_SIZE });
