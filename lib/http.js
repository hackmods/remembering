/* ==========================================================================
   HTTP plumbing: bodies, cookies, limits, static files, and Range support for
   audio, video and export downloads (iOS Safari won't play media without it).
   ========================================================================== */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2',
  '.mp4': 'video/mp4', '.m4a': 'audio/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.zip': 'application/zip',
  '.epub': 'application/epub+zip', '.pdf': 'application/pdf', '.gz': 'application/gzip', '.db': 'application/octet-stream',
  '.heic': 'image/heic', '.gif': 'image/gif', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.avif': 'image/avif',
  '.webmanifest': 'application/manifest+json'
};

const typeOf = file => TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

function send(res, status, body, headers) {
  if (res.headersSent) { try { res.end(); } catch (e) {} return; }
  res.writeHead(status, Object.assign({ 'Cache-Control': 'no-store' }, headers || {}));
  res.end(body);
}

function json(res, status, obj, headers) {
  send(res, status, JSON.stringify(obj), Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers || {}));
}

function fail(res, status, error, headers) { json(res, status, { error }, headers); }

function htmlPage(res, status, body, headers) {
  send(res, status, String(body), Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, headers || {}));
}

function redirect(res, location, status) { send(res, status || 303, '', { Location: location }); }

// A file from disk with Range support. cache is the Cache-Control value.
async function serveFile(req, res, file, opts) {
  opts = opts || {};
  let st;
  try { st = await fsp.stat(file); if (!st.isFile()) throw new Error('not a file'); }
  catch (e) { return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' }); }
  const headers = Object.assign({
    'Content-Type': opts.type || typeOf(file),
    'Cache-Control': opts.cache || 'no-cache',
    'Accept-Ranges': 'bytes',
    'Last-Modified': st.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff'
  }, opts.headers || {});
  if (opts.download) headers['Content-Disposition'] = `attachment; filename="${String(opts.download).replace(/[^\w.\- ]+/g, '_')}"`;
  const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
  headers.ETag = etag;
  if (req.headers['if-none-match'] === etag && !req.headers.range) { res.writeHead(304, headers); return res.end(); }
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || '').trim());
  if (range && (range[1] || range[2])) {
    let start, end;
    if (range[1] === '') { const n = Number(range[2]); start = Math.max(0, st.size - n); end = st.size - 1; }
    else { start = Number(range[1]); end = range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1; }
    if (start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    headers['Content-Length'] = String(end - start + 1);
    res.writeHead(206, headers);
    if (req.method === 'HEAD') return res.end();
    return pipe(fs.createReadStream(file, { start, end }), res);
  }
  headers['Content-Length'] = String(st.size);
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  return pipe(fs.createReadStream(file), res);
}

function pipe(stream, res) {
  return new Promise(resolve => {
    stream.on('error', () => { try { res.destroy(); } catch (e) {} resolve(); });
    res.on('close', () => { stream.destroy(); resolve(); });
    stream.pipe(res);
  });
}

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > max) { reject(Object.assign(new Error('That is too big.'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readBody(req, max) {
  const buf = await readRaw(req, max || 64 * 1024);
  if (!buf.length) return {};
  const type = String(req.headers['content-type'] || '');
  if (type.startsWith('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
  let body;
  try { body = JSON.parse(buf.toString('utf8')); }
  catch (e) { throw Object.assign(new Error('That request was garbled. Please try again.'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Send a JSON object.'), { status: 400 });
  return body;
}

/* ---------- rate limiting (in memory) ---------- */

const hits = new Map();
function limited(bucket, key, max, windowMs) {
  const k = bucket + '|' + key, now = Date.now();
  const list = (hits.get(k) || []).filter(t => now - t < windowMs);
  list.push(now);
  hits.set(k, list);
  return list.length > max;
}
function resetLimits() { hits.clear(); }
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.every(t => now - t > 6 * 3600000)) hits.delete(k); }, 600000).unref();

// The reverse proxy must set X-Real-IP (see docs/deploying.md); the first X-Forwarded-For entry is whatever the client claims, so it's the last resort.
function clientIp(req) {
  const real = String(req.headers['x-real-ip'] || '').trim();
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return real || fwd || req.socket.remoteAddress || '?';
}

/* ---------- cookies ---------- */

function readCookie(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || '');
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch (e) { return ''; }
}

function cookie(req, name, value, maxAgeSec, opts) {
  opts = opts || {};
  const s = opts.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=${opts.path || '/'}; HttpOnly; SameSite=${opts.sameSite || 'Lax'}; Max-Age=${maxAgeSec}${s}`;
}

// A plain form post can't carry a custom header, so refuse posts made from another site instead.
function sameSite(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (origin && origin !== 'null') {
    try { if (new URL(origin).host !== req.headers.host) return false; } catch (e) { return false; }
  }
  return true;
}

module.exports = { TYPES, typeOf, send, json, fail, htmlPage, redirect, serveFile, pipe, readRaw, readBody, limited, resetLimits, clientIp, readCookie, cookie, sameSite };
