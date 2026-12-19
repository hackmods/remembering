#!/usr/bin/env node
/* Copies the third-party browser files the site serves into public/, so the image needs no dev dependencies:
   the Paged.js polyfill (the book) and the two self-hosted fonts (static weights, never the variable font, so a
   printed PDF embeds real outlines), each with its licence. Run after `npm install` when a version changes: npm run vendor. */
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const nm = p => path.join(root, 'node_modules', p);
const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log('  ' + path.relative(root, to));
};

copy(nm('pagedjs/dist/paged.polyfill.js'), path.join(root, 'public/vendor/paged.polyfill.js'));
copy(nm('pagedjs/LICENSE.md'), path.join(root, 'public/vendor/LICENSE-pagedjs.md'));

const fonts = [
  ['@fontsource/fraunces/files', 'fraunces', ['400-normal', '400-italic', '600-normal', '700-normal', '900-normal']],
  ['@fontsource/atkinson-hyperlegible/files', 'atkinson-hyperlegible', ['400-normal', '400-italic', '700-normal']]
];
for (const [dir, name, weights] of fonts) {
  copy(nm(path.join(dir, '../LICENSE')), path.join(root, `public/fonts/LICENSE-${name}.txt`));
  for (const w of weights) {
    for (const subset of ['latin', 'latin-ext']) {
      const file = `${name}-${subset}-${w}.woff2`;
      copy(nm(path.join(dir, file)), path.join(root, 'public/fonts', file));
    }
  }
}
