/* ==========================================================================
   Photos, videos and voice memos: what a file really is, where it lives, and
   turning originals into things every phone can show.

   Originals are never changed. Each one sits in its own folder with the
   copies made from it:
     /data/media/<id[0:2]>/<id>/original.<ext>
       480.webp 480.jpg 960.webp 960.jpg 1600.webp 1600.jpg print.jpg   photos
       web.mp4 poster-480.webp poster-480.jpg poster-960.webp poster-960.jpg  videos
       audio.m4a                                                           voice memos
   Copies have no EXIF, GPS or container metadata. Only moderators (and the
   owner's originals export) ever get original.*.

   System tools: ffmpeg/ffprobe for audio and video, heif-dec (or the older
   heif-convert) for iPhone HEIC photos; sharp's own libvips can't decode HEVC.
   Missing tools are found at boot and shown on the health page.
   ========================================================================== */

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const sharp = require('sharp');

sharp.concurrency(1);
sharp.cache(false);

const PHOTO_SIZES = [480, 960, 1600];
const PRINT_EDGE = 1800;          // long edge of the book copy: 6 inches at 300 DPI
const LOW_DPI_EDGE = 900;         // below this the book page warns (under ~200 DPI at full width)
const VARIANT_RE = /^(?:(?:480|960|1600)\.(?:webp|jpg)|print\.jpg|web\.mp4|audio\.m4a|poster-(?:480|960)\.(?:webp|jpg))$/;

/* ---------- what did they actually send? Trust the bytes ---------- */

function sniff(b, declaredType) {
  const ascii = (s, e) => b.subarray(s, e).toString('latin1');
  const declared = String(declaredType || '').toLowerCase();
  const av = (ext, mime) => ({ family: 'av', ext, mime, kind: declared.startsWith('audio/') ? 'audio' : 'video' });
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { family: 'image', kind: 'photo', ext: 'jpg', mime: 'image/jpeg' };
  if (b[0] === 0x89 && ascii(1, 4) === 'PNG') return { family: 'image', kind: 'photo', ext: 'png', mime: 'image/png' };
  if (ascii(0, 4) === 'GIF8') return { family: 'image', kind: 'photo', ext: 'gif', mime: 'image/gif' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { family: 'image', kind: 'photo', ext: 'webp', mime: 'image/webp' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return { family: 'av', kind: 'audio', ext: 'wav', mime: 'audio/wav' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') return { family: 'av', kind: 'video', ext: 'avi', mime: 'video/x-msvideo' };
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 0x2a)) return { family: 'image', kind: 'photo', ext: 'tif', mime: 'image/tiff' };
  if (ascii(0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return { family: 'av', kind: 'audio', ext: 'mp3', mime: 'audio/mpeg' };
  if (ascii(0, 4) === 'OggS') return { family: 'av', kind: 'audio', ext: 'ogg', mime: 'audio/ogg' };
  if (ascii(0, 4) === 'fLaC') return { family: 'av', kind: 'audio', ext: 'flac', mime: 'audio/flac' };
  if (ascii(0, 5) === '#!AMR') return { family: 'av', kind: 'audio', ext: 'amr', mime: 'audio/amr' };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return av('webm', declared.startsWith('audio/') ? 'audio/webm' : 'video/webm');
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^(avif|avis)$/.test(brand)) return { family: 'image', kind: 'photo', ext: 'avif', mime: 'image/avif' };
    if (/^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(brand)) return { family: 'heic', kind: 'photo', ext: 'heic', mime: 'image/heic' };
    if (/^M4[AB] $/.test(brand)) return { family: 'av', kind: 'audio', ext: 'm4a', mime: 'audio/mp4' };
    if (brand === 'qt  ') return av('mov', 'video/quicktime');
    return av('mp4', declared.startsWith('audio/') ? 'audio/mp4' : 'video/mp4');
  }
  return null;
}

/* ---------- system tools ---------- */

function detectTools() {
  const has = (cmd, args) => { try { const r = spawnSync(cmd, args, { timeout: 8000, windowsHide: true }); return !r.error && r.status !== null; } catch (e) { return false; } };
  const tools = { ffmpeg: has('ffmpeg', ['-hide_banner', '-version']), ffprobe: has('ffprobe', ['-hide_banner', '-version']), heif: null, tonemap: false, nice: false, choom: false };
  for (const h of ['heif-dec', 'heif-convert']) if (has(h, ['--version'])) { tools.heif = h; break; }
  if (tools.ffmpeg) {
    try {
      const f = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { timeout: 8000, windowsHide: true, encoding: 'utf8' }).stdout || '';
      tools.tonemap = / zscale /.test(f) && / tonemap /.test(f);
    } catch (e) {}
  }
  if (process.platform === 'linux') { tools.nice = has('nice', ['true']); tools.choom = has('choom', ['--help']); }
  return tools;
}

// Runs a tool, quietly. Rejects with the tail of stderr. Heavy work runs niced and as the first thing the kernel
// kills if memory runs out, so a big transcode can never take the server (or anything beside it) down with it.
function run(tools, cmd, args, opts) {
  opts = opts || {};
  let argv = [cmd, ...args];
  if (opts.heavy && tools.nice) argv = ['nice', '-n', '10', ...argv];
  if (opts.heavy && tools.choom) argv = ['choom', '-n', '500', '--', ...argv];
  return new Promise((resolve, reject) => {
    const p = spawn(argv[0], argv.slice(1), { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', d => { if (out.length < 4e6) out += d; });
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const timer = setTimeout(() => { p.kill('SIGKILL'); }, opts.timeout || 3600000);
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} failed (${code === null ? 'killed' : code}): ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

module.exports = function createMedia({ db, dataDir, tools, now, log }) {
  now = now || Date.now;
  log = log || console;
  tools = tools || detectTools();
  const root = path.join(dataDir, 'media');

  const dirOf = id => path.join(root, id.slice(0, 2), id);
  const originalOf = m => path.join(dirOf(m.id), 'original.' + (m.ext || 'bin'));
  const fileOf = (m, variant) => path.join(dirOf(m.id), variant);
  const variantsOf = m => { try { return JSON.parse(m.variants || '[]'); } catch (e) { return []; } };

  function get(id) { return db.prepare('SELECT * FROM media WHERE id = ?').get(String(id || '')) || null; }

  async function probe(file) {
    const out = await run(tools, 'ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { timeout: 120000 });
    const j = JSON.parse(out || '{}');
    const streams = j.streams || [];
    const v = streams.find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = streams.find(s => s.codec_type === 'audio');
    let rotation = 0;
    if (v) {
      const dm = (v.side_data_list || []).find(s => s.rotation != null);
      rotation = dm ? Number(dm.rotation) : Number((v.tags || {}).rotate || 0);
    }
    const duration = Number((j.format || {}).duration) || (v && Number(v.duration)) || (a && Number(a.duration)) || null;
    return { v, a, duration, rotation, format: j.format || {} };
  }

  /* ---------- photos ---------- */

  async function processPhoto(m) {
    const dir = dirOf(m.id);
    let input = originalOf(m);
    let tmp = null;
    if (m.ext === 'heic') {
      if (!tools.heif) throw new Error('This server is missing the HEIC tool (heif-dec), so iPhone photos can\'t be read yet.');
      tmp = path.join(dir, '_heic.jpg');
      await run(tools, tools.heif, ['-q', '95', input, tmp], { timeout: 180000, heavy: true });
      // heif-convert names multi-image files out-1.jpg, out-2.jpg…; take the first.
      if (!fs.existsSync(tmp)) {
        const alt = fs.readdirSync(dir).find(f => /^_heic-\d+\.jpg$/.test(f));
        if (!alt) throw new Error('The HEIC tool made no picture.');
        tmp = path.join(dir, alt);
      }
      input = tmp;
    }
    const rot = [0, 90, 180, 270].includes(m.rotate) ? m.rotate : 0;
    const base = () => sharp(input, { failOn: 'none', animated: false }).autoOrient().rotate(rot);
    // Size as shown: swapped for EXIF orientations 5-8 (sideways phones) and for quarter turns.
    const md = await sharp(input, { failOn: 'none' }).metadata();
    const meta = { width: md.width, height: md.height };
    if ((md.orientation || 1) >= 5) [meta.width, meta.height] = [meta.height, meta.width];
    if (rot === 90 || rot === 270) [meta.width, meta.height] = [meta.height, meta.width];
    const made = [];
    for (const size of PHOTO_SIZES) {
      const img = base().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true });
      await img.clone().webp({ quality: 80 }).toFile(path.join(dir, `${size}.webp`));
      await img.clone().jpeg({ quality: 82, mozjpeg: true }).toFile(path.join(dir, `${size}.jpg`));
      made.push(`${size}.webp`, `${size}.jpg`);
    }
    await base().resize({ width: PRINT_EDGE, height: PRINT_EDGE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toFile(path.join(dir, 'print.jpg'));
    made.push('print.jpg');
    if (tmp) fs.rmSync(tmp, { force: true });
    const long = Math.max(meta.width || 0, meta.height || 0);
    return { kind: 'photo', w: meta.width, h: meta.height, duration: null, variants: made, low_dpi: long && long < LOW_DPI_EDGE ? 1 : 0 };
  }

  /* ---------- video ---------- */

  async function poster(m, src, duration) {
    const dir = dirOf(m.id);
    const frame = path.join(dir, '_poster.jpg');
    const at = duration && duration > 2 ? '1' : '0';
    await run(tools, 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', at, '-i', src, '-frames:v', '1', '-q:v', '3', frame], { timeout: 120000 });
    const made = [];
    for (const size of [480, 960]) {
      const img = sharp(frame).resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true });
      await img.clone().webp({ quality: 78 }).toFile(path.join(dir, `poster-${size}.webp`));
      await img.clone().jpeg({ quality: 80 }).toFile(path.join(dir, `poster-${size}.jpg`));
      made.push(`poster-${size}.webp`, `poster-${size}.jpg`);
    }
    fs.rmSync(frame, { force: true });
    return made;
  }

  async function processVideo(m, info) {
    const dir = dirOf(m.id);
    const src = originalOf(m);
    const out = path.join(dir, 'web.mp4');
    const tmp = path.join(dir, '_web.mp4');
    const v = info.v;
    const w = Number(v.width) || 0, h = Number(v.height) || 0;
    const hdr = /arib-std-b67|smpte2084/.test(String(v.color_transfer || ''));
    const audioOk = !info.a || info.a.codec_name === 'aac';
    const simple = v.codec_name === 'h264' && Math.max(w, h) <= 1920 && Math.min(w, h) <= 1080 && !hdr && audioOk &&
      (!v.pix_fmt || v.pix_fmt === 'yuv420p');
    const common = ['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1'];
    if (simple) {
      await run(tools, 'ffmpeg', [...common, '-c', 'copy', '-movflags', '+faststart', tmp], { timeout: 1800000, heavy: true });
    } else {
      const scale = "scale=w='if(gte(iw,ih),min(1920,iw),-2)':h='if(gte(iw,ih),-2,min(1920,ih))'";
      const fit = "scale=w='if(gte(iw,ih),-2,min(1080,iw))':h='if(gte(iw,ih),min(1080,ih),-2)'";
      const filters = [];
      if (hdr && tools.tonemap) filters.push('zscale=t=linear:npl=100', 'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=tonemap=hable:desat=0', 'zscale=t=bt709:m=bt709:r=tv');
      filters.push(scale, fit, 'format=yuv420p');
      await run(tools, 'ffmpeg', [...common, '-vf', filters.join(','), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
        '-profile:v', 'high', '-threads', '2', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', tmp], { timeout: 4 * 3600000, heavy: true });
    }
    fs.renameSync(tmp, out);
    const after = await probe(out);
    const vv = after.v || v;
    let ow = Number(vv.width) || w, oh = Number(vv.height) || h;
    if (Math.abs(after.rotation) === 90 || Math.abs(after.rotation) === 270) [ow, oh] = [oh, ow];
    const made = ['web.mp4', ...(await poster(m, out, after.duration || info.duration))];
    return { kind: 'video', w: ow, h: oh, duration: after.duration || info.duration, variants: made, low_dpi: 0 };
  }

  /* ---------- audio ---------- */

  async function processAudio(m) {
    const dir = dirOf(m.id);
    const tmp = path.join(dir, '_audio.m4a');
    await run(tools, 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', originalOf(m), '-map', '0:a:0', '-vn', '-map_metadata', '-1',
      '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', tmp], { timeout: 1800000, heavy: true });
    fs.renameSync(tmp, path.join(dir, 'audio.m4a'));
    const after = await probe(path.join(dir, 'audio.m4a'));
    return { kind: 'audio', w: null, h: null, duration: after.duration, variants: ['audio.m4a'], low_dpi: 0 };
  }

  /* ---------- the job ---------- */

  // Makes every copy for one media item. Throws a sentence a moderator can read.
  async function process(id) {
    const m = get(id);
    if (!m) return;
    if (!fs.existsSync(originalOf(m))) throw new Error('The original file is missing.');
    let result;
    if (m.kind === 'photo') {
      result = await processPhoto(m);
    } else {
      if (!tools.ffmpeg || !tools.ffprobe) throw new Error('This server is missing ffmpeg, so audio and video can\'t be processed yet.');
      const info = await probe(originalOf(m));
      if (info.v && m.kind !== 'audio') result = await processVideo(m, info);
      else if (info.a) result = await processAudio(m);
      else throw new Error('There is no sound or picture in that file.');
    }
    // Remove copies from an earlier run that this run didn't make (a rotation, a kind change).
    for (const f of variantsOf(m)) if (!result.variants.includes(f)) fs.rmSync(fileOf(m, f), { force: true });
    db.prepare("UPDATE media SET status = 'ready', error = NULL, kind = ?, w = ?, h = ?, duration = ?, variants = ?, low_dpi = ? WHERE id = ?")
      .run(result.kind, result.w || null, result.h || null, result.duration || null, JSON.stringify(result.variants), result.low_dpi, m.id);
    return result;
  }

  function markFailed(id, err) {
    db.prepare("UPDATE media SET status = 'failed', error = ? WHERE id = ?").run(String(err && err.message || err).slice(0, 500), id);
  }

  // Which lane a media item's job runs in: big video work never holds up photos and voice memos.
  const laneFor = m => (m.kind === 'video' ? 'video' : 'fast');

  // Moves a finished upload into place as a new media row. Returns the row.
  function adopt({ id, file, sniffed, upload, sha256, owner }) {
    const m = { id, ext: sniffed.ext };
    fs.mkdirSync(dirOf(id), { recursive: true });
    fs.renameSync(file, originalOf(m));
    const position = owner.entry_id
      ? (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM media WHERE entry_id = ?').get(owner.entry_id).p)
      : (db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM media WHERE draft_id = ?').get(owner.draft_id).p);
    db.prepare(`INSERT INTO media (id, entry_id, draft_id, purpose, kind, original_name, mime, ext, size, sha256, status, position, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?)`)
      .run(id, owner.entry_id || null, owner.entry_id ? null : owner.draft_id, owner.purpose || 'entry', sniffed.kind,
        String(upload.name || '').slice(0, 200), sniffed.mime, sniffed.ext, upload.size, sha256, position, upload.source || 'upload', now());
    return get(id);
  }

  // Deletes the files of one media item (originals too). The row is the caller's business.
  function removeFiles(m) { fs.rmSync(dirOf(m.id), { recursive: true, force: true }); }

  // Disk used by media, per kind, for the health page.
  function usage() {
    return db.prepare("SELECT kind, COUNT(*) AS n, SUM(size) AS bytes FROM media GROUP BY kind").all();
  }

  return { sniff, process, markFailed, laneFor, adopt, removeFiles, get, dirOf, originalOf, fileOf, variantsOf, probe, usage, tools, run: (c, a, o) => run(tools, c, a, o), VARIANT_RE };
};

Object.assign(module.exports, { sniff, detectTools, VARIANT_RE, PHOTO_SIZES });
