/* Boot: node server.js. Settings come from the environment (see .env.example). */
'use strict';

const http = require('http');
const createApp = require('./lib/app');

const PORT = Number(process.env.PORT) || 3000;
const app = createApp({ env: process.env });

const server = http.createServer((req, res) => {
  app.handler(req, res).catch(e => {
    console.error('[server]', e && e.stack || e);
    if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end('Something went wrong.'); }
    else res.destroy();
  });
});

// Big uploads arrive in chunks and big exports download slowly: keep sockets patient.
server.requestTimeout = 15 * 60 * 1000;
server.headersTimeout = 65 * 1000;
server.keepAliveTimeout = 65 * 1000;

server.listen(PORT, () => {
  console.log(`[server] ${app.settings.get('site_name')} on :${PORT} (data in ${app.dataDir})`);
  app.start();
});

let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[server] ${signal}: finishing up`);
  server.close(() => { app.close(); process.exit(0); });
  setTimeout(() => { app.close(); process.exit(0); }, 10000).unref();
}
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
