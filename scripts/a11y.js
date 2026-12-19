/* npm run a11y: axe-core accessibility check of the public pages, in Edge or Chrome, at phone and desktop widths.
   Start the dev server first (npm run dev), optionally with sample data (node scripts/seed-dev.js).
   node scripts/a11y.js [http://localhost:3000] */
'use strict';
const fs = require('fs');
const { chromium } = require('playwright-core');
const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const axe = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const PAGES = ['/', '/share', '/about', '/notes', '/my', '/family', '/admin/login'];

(async () => {
  let browser;
  for (const channel of ['msedge', 'chrome']) { try { browser = await chromium.launch({ channel }); break; } catch (e) {} }
  if (!browser) { console.error('Needs Edge or Chrome installed.'); process.exit(1); }
  let problems = 0;
  try {
    for (const vp of [{ width: 375, height: 812 }, { width: 1280, height: 900 }]) {
      const page = await browser.newPage({ viewport: vp, bypassCSP: true });
      const first = await page.goto(base + '/').catch(() => null);
      const m = first && /href="(\/m\/[^"]+)"/.exec(await first.text());
      for (const p of PAGES.concat(m ? [m[1]] : [])) {
        await page.goto(base + p, { waitUntil: 'networkidle' });
        await page.addScriptTag({ content: axe });
        const r = await page.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }));
        for (const v of r.violations) {
          problems++;
          console.log(`${vp.width}px ${p}: [${v.impact}] ${v.id}: ${v.help}`);
          for (const n of v.nodes.slice(0, 3)) console.log('    ' + n.target.join(' '));
        }
      }
      await page.close();
    }
  } finally { await browser.close(); }
  console.log(problems ? `${problems} problem(s).` : 'No accessibility problems found.');
  process.exit(problems ? 1 : 0);
})();
