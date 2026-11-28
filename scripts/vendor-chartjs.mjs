// Copies the Chart.js UMD build from the pinned npm `chart.js` package into
// vendor/chartjs/<version>/ so the app loads it from its own origin and the service worker
// can precache it. Run: npm run vendor:chartjs   (then update the path in src/charts.js and
// sw.js if the version changed, and bump CACHE in sw.js)
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkgDir = require.resolve('chart.js').replace(/dist\/chart\.cjs$/, '');
const { version } = JSON.parse(readFileSync(`${pkgDir}package.json`, 'utf8'));
const out = new URL(`../vendor/chartjs/${version}/`, import.meta.url);
mkdirSync(out, { recursive: true });

let src = readFileSync(`${pkgDir}dist/chart.umd.min.js`, 'utf8');
src = src.replace(/\n?\/\/# sourceMappingURL=.*$/m, '\n');
writeFileSync(new URL('chart.umd.min.js', out), src);
copyFileSync(`${pkgDir}LICENSE.md`, new URL('LICENSE.md', out));
console.log(`vendored chart.js ${version}`);
