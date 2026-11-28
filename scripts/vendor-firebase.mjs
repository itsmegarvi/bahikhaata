// Copies the Firebase browser ES modules (app, auth, firestore) from the pinned npm
// `firebase` package into vendor/firebase/<version>/ so the app loads them from its own
// origin and the service worker can precache them. The CDN-style builds import
// firebase-app.js from www.gstatic.com; that import is rewritten to the local copy.
// Run: npm run vendor:firebase   (then bump CACHE in sw.js and the version in src/*.js)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkgDir = require.resolve('firebase/package.json').replace(/package\.json$/, '');
const { version } = JSON.parse(readFileSync(`${pkgDir}package.json`, 'utf8'));
const out = new URL(`../vendor/firebase/${version}/`, import.meta.url);
mkdirSync(out, { recursive: true });

for (const name of ['firebase-app.js', 'firebase-auth.js', 'firebase-firestore.js']) {
  let src = readFileSync(`${pkgDir}${name}`, 'utf8');
  src = src.replaceAll(`https://www.gstatic.com/firebasejs/${version}/firebase-app.js`, './firebase-app.js');
  src = src.replace(/\n?\/\/# sourceMappingURL=.*$/m, '\n');
  if (src.includes('gstatic.com')) throw new Error(`${name} still references gstatic.com`);
  writeFileSync(new URL(name, out), src);
  console.log(`vendor/firebase/${version}/${name}`);
}
