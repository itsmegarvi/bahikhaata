// Copies the SheetJS ES module build from the pinned `xlsx` devDependency (installed from the
// official https://cdn.sheetjs.com tarball; the npm registry copy is outdated) into
// vendor/sheetjs/<version>/ so CSV/XLSX statements are read on the device with no CDN, and the
// service worker can precache it. Run: npm run vendor:sheetjs   (then update SHEETJS_VERSION in
// src/import/sheet.js and the path in sw.js if the version changed, and bump CACHE in sw.js)
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The package's "exports" map hides package.json, so resolve the main file and step up from it.
const pkgDir = require.resolve('xlsx').replace(/xlsx\.js$/, '');
const { version } = JSON.parse(readFileSync(`${pkgDir}package.json`, 'utf8'));
const out = new URL(`../vendor/sheetjs/${version}/`, import.meta.url);
mkdirSync(out, { recursive: true });

let src = readFileSync(`${pkgDir}xlsx.mjs`, 'utf8');
src = src.replace(/\n?\/\/# sourceMappingURL=.*$/m, '\n');
writeFileSync(new URL('xlsx.mjs', out), src);
copyFileSync(`${pkgDir}LICENSE`, new URL('LICENSE', out));
console.log(`vendored sheetjs ${version}`);
