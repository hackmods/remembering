/* npm run dev: the server on :3000 with data in ./data-dev and mail written to data-dev/dev-outbox. */
'use strict';
const path = require('path');
process.env.DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data-dev');
process.env.ADMIN_EMAILS = process.env.ADMIN_EMAILS || 'owner@example.test';
process.env.NOINDEX = '1';
require('../server');
