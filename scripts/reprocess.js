/* ==========================================================================
   Re-makes the web copies (thumbnails, web video, voice audio) from the
   originals. Use after restoring originals from the bucket, or after
   changing the media pipeline.
     node scripts/reprocess.js            only media whose copies are missing
     node scripts/reprocess.js --all      everything
   Run it inside the container (docker compose exec, or your host's console):
   it works on DATA_DIR directly. Stop the app first for --all on a big site.
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const createApp = require('../lib/app');

const all = process.argv.includes('--all');
const app = createApp({ env: process.env, log: { log() {}, warn: console.warn, error: console.error } });
const rows = app.db.prepare("SELECT id FROM media WHERE purpose != 'bookpdf' ORDER BY created_at").all();

(async () => {
  let done = 0, failed = 0, skipped = 0;
  for (const { id } of rows) {
    const m = app.media.get(id);
    const orig = app.media.originalOf(m);
    if (!fs.existsSync(orig)) { console.warn(`missing original: ${id} (${path.relative(app.dataDir, orig)})`); failed++; continue; }
    const have = app.media.variantsOf ? app.media.variantsOf(m) : [];
    const missing = !have.length || have.some(v => !fs.existsSync(app.media.fileOf(m, v)));
    if (!all && m.status === 'ready' && !missing) { skipped++; continue; }
    try { await app.media.process(id); done++; process.stdout.write('.'); }
    catch (e) { failed++; console.warn(`\n${id}: ${e.message}`); }
  }
  console.log(`\nRe-made ${done}, already fine ${skipped}, failed ${failed}.`);
  app.close();
  process.exit(failed ? 1 : 0);
})();
