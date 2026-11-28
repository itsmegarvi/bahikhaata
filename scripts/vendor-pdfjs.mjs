// Copies the pdf.js browser build (main module and worker) from the pinned npm `pdfjs-dist`
// package into vendor/pdfjs/<version>/ so statements are read on the device with no CDN, and
// the service worker can precache it. Run: npm run vendor:pdfjs   (then update PDFJS_VERSION in
// src/import/pdfItems.js and the paths in sw.js if the version changed, and bump CACHE in sw.js)
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkgDir = require.resolve('pdfjs-dist/package.json').replace(/package\.json$/, '');
const { version } = JSON.parse(readFileSync(`${pkgDir}package.json`, 'utf8'));
const out = new URL(`../vendor/pdfjs/${version}/`, import.meta.url);
mkdirSync(out, { recursive: true });

for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  let src = readFileSync(`${pkgDir}build/${file}`, 'utf8');
  src = src.replace(/\n?\/\/# sourceMappingURL=.*$/m, '\n');
  writeFileSync(new URL(file, out), src);
}
copyFileSync(`${pkgDir}LICENSE`, new URL('LICENSE', out));
console.log(`vendored pdfjs-dist ${version}`);
