#!/usr/bin/env node
// Draws public/img/og-default.jpg, the picture shown when a link to the site is shared and no portrait is
// set yet. It names no one, because it's the same for every site. Uses the Edge or Chrome on this computer.
// Run: node scripts/make-og-image.js [--browser <path to chrome.exe or msedge.exe>]
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const font = f => 'data:font/woff2;base64,' + fs.readFileSync(path.join(root, 'public/fonts', f)).toString('base64');

const page = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: F; font-weight: 900; src: url(${font('fraunces-latin-900-normal.woff2')}) format("woff2"); }
@font-face { font-family: A; font-weight: 400; src: url(${font('atkinson-hyperlegible-latin-400-normal.woff2')}) format("woff2"); }
@font-face { font-family: A; font-weight: 700; src: url(${font('atkinson-hyperlegible-latin-700-normal.woff2')}) format("woff2"); }
html, body { margin: 0; }
.card { width: 1200px; height: 630px; box-sizing: border-box; background: #191816; color: #eeeae2; display: flex; flex-direction: column;
  align-items: center; justify-content: center; text-align: center; padding: 60px; }
.kicker { font: 700 24px A, sans-serif; letter-spacing: .42em; text-transform: uppercase; color: #b9b2a6; margin: 0 0 22px; padding-left: .42em; }
h1 { font: 900 118px/1 F, serif; margin: 0; }
.rule { width: 120px; height: 2px; background: #5b554c; margin: 40px 0 34px; }
.cta { font: 400 30px A, sans-serif; color: #b9b2a6; margin: 0; }
</style></head><body><div class="card">
<p class="kicker">In memory</p>
<h1>Remembering</h1>
<div class="rule"></div>
<p class="cta">Share a memory, a photo or a voice memo</p>
</div></body></html>`;

function findBrowser(given) {
  const list = [given, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  return list.find(p => p && fs.existsSync(p));
}

(async () => {
  const i = process.argv.indexOf('--browser');
  const exe = findBrowser(i > 0 ? process.argv[i + 1] : null);
  if (!exe) throw new Error('No Edge or Chrome found. Pass --browser <path>.');
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ executablePath: exe });
  try {
    const p = await browser.newPage({ viewport: { width: 1200, height: 630 } });
    await p.setContent(page);
    await p.evaluate(() => document.fonts.ready);
    const out = path.join(root, 'public/img/og-default.jpg');
    await p.screenshot({ path: out, type: 'jpeg', quality: 88 });
    console.log('Saved ' + out);
  } finally { await browser.close(); }
})().catch(e => { console.error('Error: ' + e.message); process.exitCode = 1; });
