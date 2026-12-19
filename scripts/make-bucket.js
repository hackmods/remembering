/* Creates the bucket named in BACKUP_S3_BUCKET (if needed) and turns on versioning.
   Uses the same BACKUP_S3_* settings as the site. Run once:
     node scripts/make-bucket.js     (with the BACKUP_S3_* variables set) */
'use strict';
const createOffsite = require('../lib/offsite');
const off = createOffsite({ env: process.env, log: console });
if (!off.on) { console.error('Set BACKUP_S3_ENDPOINT, BACKUP_S3_REGION, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY and BACKUP_S3_BUCKET first.'); process.exit(1); }
off.makeBucket()
  .then(() => console.log(`Bucket ${off.settings.bucket} is ready, with versioning on. Don't add expiry (lifecycle) rules to it.`))
  .catch(e => { console.error('Failed:', e.message); process.exit(1); });
