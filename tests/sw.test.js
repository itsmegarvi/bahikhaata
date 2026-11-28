// The service worker (sw.js) run in a fake worker scope: precache and fetch strategy (final review I6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
// A response that has not arrived within `ms` counts as "waiting on the network".
const within = (p, ms = 500) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`no response within ${ms} ms`)), ms).unref())]);

function loadSw(hostname = 'example.github.io') {
  const origin = `https://${hostname}`;
  const listeners = {};
  const store = new Map(); // url without query -> Response
  const fetches = [];
  let added = null;
  const keyOf = (r) => {
    const u = new URL(typeof r === 'string' ? r : r.url, `${origin}/`);
    return `${u.origin}${u.pathname}`;
  };
  const caches = {
    open: async () => ({
      addAll: async (reqs) => { added = reqs; },
      put: async (req, res) => { store.set(keyOf(req), res); },
    }),
    match: async (req) => store.get(keyOf(req)),
    keys: async () => [],
    delete: async () => true,
  };
  const scope = {
    location: new URL(`${origin}/`),
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: { claim: () => {} },
  };
  // A worker resolves relative Request URLs against its scope; Node's Request needs them absolute.
  class ScopedRequest extends Request {
    constructor(input, init) { super(typeof input === 'string' ? new URL(input, `${origin}/`).href : input, init); }
  }
  const ctx = {
    self: scope, location: scope.location, caches, URL, Request: ScopedRequest, Response, console,
    fetch: (req, init) => { fetches.push({ url: keyOf(req), init }); return ctx.nextFetch(req); },
    nextFetch: () => new Promise(() => {}), // default: the network never answers
  };
  vm.runInNewContext(SRC, ctx);
  const fire = (url, mode = 'cors') => {
    let p = null;
    listeners.fetch({ request: { method: 'GET', url: `${origin}/${url}`, mode }, respondWith: (x) => { p = x; } });
    return p;
  };
  return { ctx, listeners, store, fetches, fire, origin, added: () => added, put: (path, body) => store.set(`${origin}/${path}`, new Response(body)) };
}

test('install precaches every shell file with cache: reload (skips the HTTP cache)', async () => {
  const sw = loadSw();
  let waited;
  sw.listeners.install({ waitUntil: (p) => { waited = p; } });
  await waited;
  const reqs = sw.added();
  assert.ok(reqs.length > 40);
  assert.ok(reqs.every((r) => r instanceof Request && r.cache === 'reload'));
  assert.ok(reqs.some((r) => r.url === `${sw.origin}/`));
  assert.ok(reqs.some((r) => r.url.endsWith('/src/app.js')));
});

test('production host: a cached app file is served at once, without waiting on the network', async () => {
  const sw = loadSw();
  sw.put('src/app.js', 'cached app');
  const res = await within(sw.fire('src/app.js'));
  assert.equal(await res.text(), 'cached app');
  assert.equal(sw.fetches.length, 0);
});

test('production host: a navigation is answered from the cache, query ignored', async () => {
  const sw = loadSw();
  sw.put('', 'the shell');
  const res = await within(sw.fire('?emulator=1', 'navigate'));
  assert.equal(await res.text(), 'the shell');
});

test('production host: an uncached file goes to the network with cache: no-cache', async () => {
  const sw = loadSw();
  sw.ctx.nextFetch = async () => new Response('fresh');
  const res = await sw.fire('icons/other.png');
  assert.equal(await res.text(), 'fresh');
  assert.equal(sw.fetches[0].init.cache, 'no-cache');
});

test('development host: app files are fetched network-first (no-cache), cache when offline', async () => {
  const sw = loadSw('localhost');
  sw.put('src/app.js', 'cached app');
  sw.ctx.nextFetch = async () => new Response('edited app');
  assert.equal(await (await sw.fire('src/app.js')).text(), 'edited app');
  assert.equal(sw.fetches[0].init.cache, 'no-cache');
  sw.ctx.nextFetch = async () => { throw new TypeError('offline'); };
  assert.equal(await (await sw.fire('src/app.js')).text(), 'cached app');
});

test('vendor files stay cache-first', async () => {
  const sw = loadSw();
  sw.put('vendor/chartjs/4.5.1/chart.umd.min.js', 'chart');
  assert.equal(await (await sw.fire('vendor/chartjs/4.5.1/chart.umd.min.js')).text(), 'chart');
  assert.equal(sw.fetches.length, 0);
});

// I9 (final review): the precache list matches the app's runtime files, and the three version
// strings move together so an installed copy always picks up a release.
const ROOT = new URL('../', import.meta.url);
const shellOf = (src) => [...src.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
function walk(dir) {
  return readdirSync(new URL(dir, ROOT)).flatMap((name) => {
    const rel = `${dir}${name}`;
    return statSync(new URL(rel, ROOT)).isDirectory() ? walk(`${rel}/`) : [rel];
  });
}

test('sw.js SHELL lists exactly the runtime app files, and every vendored path exists', () => {
  const shell = shellOf(SRC);
  assert.equal(new Set(shell).size, shell.length, 'no duplicates');
  const runtime = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'firebase-config.js',
    ...walk('src/').filter((f) => f.endsWith('.js')), ...walk('icons/')].sort();
  assert.deepEqual(shell.filter((p) => !p.startsWith('vendor/')).sort(), runtime);
  for (const p of shell.filter((x) => x.startsWith('vendor/'))) assert.ok(existsSync(new URL(p, ROOT)), `${p} exists`);
});

test('CACHE, VERSION and package.json agree', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', ROOT), 'utf8')).version;
  const version = readFileSync(new URL('src/app.js', ROOT), 'utf8').match(/export const VERSION = '([^']+)'/)[1];
  const cache = SRC.match(/const CACHE = '([^']+)'/)[1];
  assert.equal(version, pkg);
  assert.equal(cache, `bahikhaata-v${pkg}`);
});
