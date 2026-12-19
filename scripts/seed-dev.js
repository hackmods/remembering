/* ==========================================================================
   Fills a DEV data folder with a made-up person and example memories
   (lib/examples.js) so the wall, the queue and the book can be looked at. Never for production: refuses
   if NODE_ENV=production or if the folder already has real memories.
   node scripts/seed-dev.js [dataDir]   (default ./data-dev)
   A demo site gets the same examples by itself: EXAMPLES=1 + NOINDEX=1.
   ========================================================================== */
'use strict';

const path = require('path');
if (process.env.NODE_ENV === 'production') { console.error('Not in production.'); process.exit(1); }
const dataDir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'data-dev'));
const createApp = require('../lib/app');
const examples = require('../lib/examples');
const app = createApp({ dataDir, env: { ADMIN_EMAILS: 'owner@example.test' }, log: { log() {}, error: console.error, warn() {} } });

const real = app.db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE NOT ${examples.WHERE}`).get().n;
if (real) { console.error('This folder has real memories in it. Not seeding.'); process.exit(1); }

(async () => {
  examples.persona({ settings: app.settings });
  await examples.portrait({ db: app.db, media: app.media, settings: app.settings, jobs: app.jobs, dataDir }, { processNow: true });
  const old = examples.clear({ db: app.db, media: app.media });
  const n = await examples.seed({ db: app.db, media: app.media, entries: app.entries, jobs: app.jobs, dataDir }, { processNow: true, by: 'owner@example.test' });
  console.log(`Added ${n} example memories (11 approved, 1 family-only, 3 waiting)${old ? `, replacing ${old}` : ''} in ${dataDir}`);
  app.close();
})().catch(e => { console.error(e); process.exit(1); });
