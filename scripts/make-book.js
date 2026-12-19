'use strict';
// Makes the print-ready PDF of the memorial book using your installed Edge or Chrome.
// Run: node scripts/make-book.js --site https://... --token rmb_... [--edition public|family] [--trim kdp|lulu|letter] [--bleed] [--large] [--cover [--paper cream|white]]

const fs = require('fs');
const path = require('path');

const USAGE = `Usage: node scripts/make-book.js [options]

  --site <url>        Site address (default: env MEMORIAL_SITE, else http://localhost:3000)
  --token <rmb_...>   Backup token (default: env MEMORIAL_TOKEN; optional on localhost)
                      Get one in Admin -> People -> Backup tokens.
  --edition <name>    public | family            (default: public)
  --trim <name>       kdp | lulu | letter        (default: kdp)
  --bleed             Add print bleed
  --large             Larger type, for readers who find small print hard
  --cover             Also make the cover PDF (back, spine, front), sized for the book (kdp and lulu only)
  --paper <name>      cream | white: the paper, for the cover spine width (default: cream)
  --out <file.pdf>    Output file (default: memorial-book-<edition>-<trim>-<date>.pdf)
  --browser <path>    Path to chrome.exe / msedge.exe if neither is found automatically
  --help              Show this help

Uses the Edge or Chrome already installed on this PC. Upload the result in
Admin -> Exports -> Book PDF.`;

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error('Missing value for ' + a);
      return argv[++i];
    };
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--bleed') o.bleed = true;
    else if (a === '--large') o.large = true;
    else if (a === '--cover') o.cover = true;
    else if (a === '--paper') o.paper = val();
    else if (a === '--site') o.site = val();
    else if (a === '--token') o.token = val();
    else if (a === '--edition') o.edition = val();
    else if (a === '--trim') o.trim = val();
    else if (a === '--out') o.out = val();
    else if (a === '--browser') o.browser = val();
    else throw new Error('Unknown option ' + a);
  }
  return o;
}

function fail(msg) {
  console.error('\nError: ' + msg);
  process.exitCode = 1;
}

async function launch(chromium, browserPath) {
  const tried = [];
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel });
    } catch (e) {
      tried.push(channel);
    }
  }
  if (browserPath) {
    try {
      return await chromium.launch({ executablePath: browserPath });
    } catch (e) {
      throw new Error('Could not start the browser at ' + browserPath + ': ' + e.message.split('\n')[0]);
    }
  }
  throw new Error('Could not find Edge or Chrome. Install one, or pass --browser "C:\\path\\to\\chrome.exe".');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const site = (args.site || process.env.MEMORIAL_SITE || 'http://localhost:3000').replace(/\/+$/, '');
  const token = args.token || process.env.MEMORIAL_TOKEN || '';
  const edition = args.edition || 'public';
  const trim = args.trim || 'kdp';
  if (!['public', 'family'].includes(edition)) throw new Error('--edition must be public or family');
  if (!['kdp', 'lulu', 'letter'].includes(trim)) throw new Error('--trim must be kdp, lulu or letter');

  let isLocal = false;
  try {
    const h = new URL(site).hostname;
    isLocal = h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
  } catch (e) {
    throw new Error('Invalid --site address: ' + site);
  }
  if (!token && !isLocal) {
    throw new Error('A token is required. Pass --token or set MEMORIAL_TOKEN (Admin -> People -> Backup tokens).');
  }

  const date = new Date().toISOString().slice(0, 10);
  const out = path.resolve(args.out || `memorial-book-${edition}-${trim}${args.large ? '-large' : ''}-${date}.pdf`);

  let chromium;
  try {
    chromium = require('playwright-core').chromium;
  } catch (e) {
    throw new Error('playwright-core is not installed. Run "npm install" in the project folder first.');
  }

  const browser = await launch(chromium, args.browser);
  let timer = null;
  try {
    const ctxOpts = {};
    if (token) ctxOpts.extraHTTPHeaders = { Authorization: 'Bearer ' + token };
    const context = await browser.newContext(ctxOpts);
    const page = await context.newPage();

    const url = `${site}/admin/book?edition=${encodeURIComponent(edition)}&trim=${encodeURIComponent(trim)}${args.bleed ? '&bleed=1' : ''}${args.large ? '&type=large' : ''}`;
    console.log('Opening ' + url);
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    const status = resp ? resp.status() : 0;
    const tokenMsg = 'The site refused the token (wrong, revoked, or missing). Make a new one in Admin -> People -> Backup tokens.';
    if (status === 401 || status === 403 || /\/admin\/login/.test(page.url())) throw new Error(tokenMsg);
    if (status >= 400) throw new Error('The site answered HTTP ' + status + ' for the book page.');

    console.log('Building the book (this can take several minutes)');
    let lastPages = -1;
    let lastLog = Date.now();
    timer = setInterval(async () => {
      try {
        const n = await page.evaluate(() => document.querySelectorAll('.pagedjs_page').length);
        process.stdout.write('.');
        if (n !== lastPages && Date.now() - lastLog > 25000) {
          process.stdout.write(' ' + n + ' pages ');
          lastLog = Date.now();
        }
        lastPages = n;
      } catch (e) { /* page busy */ }
    }, 10000);

    await page.waitForFunction(() => window.bookReady === true, null, { timeout: 15 * 60 * 1000, polling: 1000 });
    clearInterval(timer);
    timer = null;
    console.log('');

    const info = await page.evaluate(() => window.bookInfo || {});
    console.log('Pages: ' + (info.pages != null ? info.pages : 'unknown'));
    console.log('Low-resolution images: ' + (info.lowDpi != null ? info.lowDpi : 'unknown'));
    const warnings = Array.isArray(info.warnings) ? info.warnings : [];
    if (warnings.length) {
      console.log('Warnings:');
      for (const w of warnings) console.log('  - ' + w);
    } else {
      console.log('Warnings: none');
    }

    console.log('Writing PDF ...');
    await page.pdf({ path: out, preferCSSPageSize: true, printBackground: true, timeout: 0 });
    const mb = fs.statSync(out).size / (1024 * 1024);
    console.log(`Saved ${out} (${mb.toFixed(1)} MB)`);
    console.log("Upload it in Admin \u2192 Exports \u2192 Book PDF so it's kept with the archive.");

    if (args.cover) {
      if (trim === 'letter') {
        console.log('No cover for Letter: it is for home printing.');
      } else {
        const coverOut = out.replace(/\.pdf$/i, '') + '-cover.pdf';
        const paper = args.paper === 'white' ? 'white' : 'cream';
        const coverUrl = `${site}/admin/book/cover?trim=${encodeURIComponent(trim)}&pages=${encodeURIComponent(info.pages || '')}&paper=${paper}&edition=${encodeURIComponent(edition)}`;
        console.log('Opening ' + coverUrl);
        await page.goto(coverUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await page.waitForFunction(() => window.bookReady === true, null, { timeout: 120000, polling: 500 });
        await page.pdf({ path: coverOut, preferCSSPageSize: true, printBackground: true, timeout: 0 });
        console.log(`Saved ${coverOut} (the printer's cover file)`);
      }
    }
  } finally {
    if (timer) clearInterval(timer);
    await browser.close().catch(() => {});
  }
}

main().catch((e) => {
  fail((e && e.message ? e.message : String(e)).split('\n')[0]);
});
