// Spendmark service worker: precaches the app shell and the vendored libraries so the
// app opens offline. Bump CACHE whenever any file below changes so installed copies update.
const CACHE = 'spendmark-v0.5.0';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'firebase-config.js',
  'src/app.js',
  'src/auth.js',
  'src/db.js',
  'src/seed.js',
  'src/money.js',
  'src/dates.js',
  'src/emulator.js',
  'src/expense-form.js',
  'src/aggregate.js',
  'src/charts.js',
  'src/ui.js',
  'src/export.js',
  'src/family.js',
  'src/views/dashboard.js',
  'src/views/entry.js',
  'src/views/expenses.js',
  'src/views/import.js',
  'src/views/join.js',
  'src/views/settings.js',
  'src/import/pdfItems.js',
  'src/import/tableParser.js',
  'src/import/headers.js',
  'src/import/normalise.js',
  'src/import/balance.js',
  'src/import/merchant.js',
  'src/import/rules.js',
  'src/import/dedupe.js',
  'src/import/match.js',
  'src/import/diagnostic.js',
  'src/import/types.js',
  'src/import/session.js',
  'src/import/sheet.js',
  'src/import/commit.js',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'vendor/chartjs/4.5.1/chart.umd.min.js',
  'vendor/pdfjs/6.5.438/pdf.min.mjs',
  'vendor/pdfjs/6.5.438/pdf.worker.min.mjs',
  'vendor/sheetjs/0.20.3/xlsx.mjs',
  'vendor/firebase/13.3.0/firebase-app.js',
  'vendor/firebase/13.3.0/firebase-auth.js',
  'vendor/firebase/13.3.0/firebase-firestore.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Only our own files. Firebase Auth and Firestore traffic goes straight to the network
  // (Firestore keeps its own offline cache in IndexedDB).
  // The local emulators (dev-only emulator mode) are on other ports, so other origins, and are
  // skipped here too; the /emulator/ check also covers an emulator proxied on this origin.
  if (url.origin !== location.origin) return;
  if (url.pathname.includes('/__/')) return; // Firebase auth helper paths
  if (url.pathname.startsWith('/emulator/')) return; // Auth emulator pages

  // vendor/ paths carry a pinned version, so their content never changes: cache first.
  if (url.pathname.includes('/vendor/')) {
    e.respondWith(caches.match(e.request).then((hit) => hit || fetchAndCache(e.request)));
    return;
  }

  // App files: network first so updates show when online, cache when offline.
  e.respondWith(
    fetchAndCache(e.request).catch(() =>
      caches.match(e.request, { ignoreSearch: true })
        .then((hit) => hit || (e.request.mode === 'navigate' ? caches.match('index.html') : Response.error())),
    ),
  );
});

function fetchAndCache(request) {
  return fetch(request).then((res) => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(request, copy));
    }
    return res;
  });
}
