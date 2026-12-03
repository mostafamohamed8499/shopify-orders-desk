/* Dev-only: builds test/out/ui-preview.html from the real renderer/index.html plus the fake bridge
   in test/ui-mock.js, so the UI can be opened in a plain browser (or Playwright) without Electron. */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'out');
fs.mkdirSync(out, { recursive: true });

let html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
html = html
  .replace(/(href|src)="(?!\.\.\/|https?:|data:|#)([^"]+)"/g, '$1="../../renderer/$2"')
  .replace(/src="\.\.\/src\//g, 'src="../../src/')
  .replace('<script src="../../src/shared/areas.js"></script>',
    '<script src="../ui-mock.js"></script><script src="../../src/shared/areas.js"></script>');
fs.writeFileSync(path.join(out, 'ui-preview.html'), html);
console.log('Wrote', path.join(out, 'ui-preview.html'));
