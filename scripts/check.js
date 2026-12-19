/* npm run check: every JavaScript file parses, and every server module loads. */
'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const files = [];
for (const dir of ['', 'lib', 'views', 'scripts', 'public/js', 'test']) {
  const full = path.join(root, dir);
  if (!fs.existsSync(full)) continue;
  for (const f of fs.readdirSync(full)) if (f.endsWith('.js')) files.push(path.join(full, f));
}
let bad = 0;
for (const f of files) {
  try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); }
  catch (e) { bad++; console.error(String(e.stderr || e.message)); }
}
for (const f of fs.readdirSync(path.join(root, 'lib'))) {
  try { require(path.join(root, 'lib', f)); } catch (e) { bad++; console.error(`lib/${f}: ${e.message}`); }
}
try { require(path.join(root, 'views')); } catch (e) { bad++; console.error(`views: ${e.message}`); }
console.log(bad ? `${bad} problem(s) in ${files.length} files.` : `All ${files.length} files OK.`);
process.exit(bad ? 1 : 0);
