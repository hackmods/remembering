/* ==========================================================================
   Writing ZIP files to disk with yazl, split into volumes.

   Exports are "stored" (no compression: photos and videos are compressed
   already) and split so no single file passes ~3.9 GB: FAT32 USB sticks
   can't hold bigger files, and some unzippers choke on ZIP64. Each volume is
   a complete ZIP on its own; unzipping every part into one folder rebuilds
   the whole thing.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const yazl = require('yazl');

const VOLUME_MAX = 3900 * 1024 * 1024;
const FIXED_DATE = new Date('2026-12-01T00:00:00Z');

// baseName: 'nell-hartwood-archive-public' -> nell-hartwood-archive-public.zip, or -part1.zip, -part2.zip… when split.
module.exports = function createVolumes(outDir, baseName, maxBytes) {
  maxBytes = maxBytes || VOLUME_MAX;
  fs.mkdirSync(outDir, { recursive: true });
  const done = [];
  let zip = null, file = null, used = 0, n = 0, finishing = [];

  function open() {
    n++;
    file = path.join(outDir, `${baseName}-part${n}.zip`);
    zip = new yazl.ZipFile();
    const out = fs.createWriteStream(file);
    const finished = new Promise((resolve, reject) => { out.on('close', resolve); out.on('error', reject); zip.outputStream.on('error', reject); });
    zip.outputStream.pipe(out);
    finishing.push(finished.then(() => done.push({ name: path.basename(file), bytes: fs.statSync(file).size })));
    used = 0;
  }

  function room(bytes) {
    if (!zip) open();
    // ~100 bytes of headers per entry, and the central directory at the end.
    if (used > 0 && used + bytes + 512 > maxBytes) { zip.end(); open(); }
    used += bytes + 200;
  }

  return {
    addFile(src, name, size) {
      size = size == null ? fs.statSync(src).size : size;
      room(size);
      zip.addFile(src, name.replace(/\\/g, '/'), { compress: false, mtime: FIXED_DATE });
    },
    addBuffer(buf, name, compress) {
      room(buf.length);
      zip.addBuffer(buf, name.replace(/\\/g, '/'), { compress: !!compress, mtime: FIXED_DATE });
    },
    // Ends the last volume. One volume is renamed without "-part1". Returns [{ name, bytes }].
    async end() {
      if (!zip) open();
      zip.end();
      await Promise.all(finishing);
      if (done.length === 1) {
        const only = path.join(outDir, `${baseName}.zip`);
        fs.renameSync(path.join(outDir, done[0].name), only);
        done[0].name = path.basename(only);
      }
      return done.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    }
  };
};

module.exports.VOLUME_MAX = VOLUME_MAX;
