// Dev-only emulator mode: lets the UI run against the local Firebase emulators without a real
// Firebase project. It is on ONLY when the page is served from localhost or 127.0.0.1 AND the
// URL carries ?emulator=1. On any other host (GitHub Pages included) it is always off.
// Start the emulators with: npx firebase emulators:start --only auth,firestore --project demo-bahikhaata

const HOSTS = ['localhost', '127.0.0.1'];

/** @param {{hostname?: string, search?: string} | null | undefined} loc a `location`-like object */
export function isEmulatorMode(loc) {
  if (!loc || !HOSTS.includes(loc.hostname)) return false;
  return new URLSearchParams(loc.search || '').get('emulator') === '1';
}

// Ports match firebase.json. The emulator host is the page's own hostname: the Auth emulator's
// redirect sign-in passes its result through an iframe, which the browser only lets read the
// sign-in page's storage when both are the same site (localhost and 127.0.0.1 are different
// sites). A demo-* project id keeps the emulators from reaching any real project.
/** @param {{hostname: string}} loc */
export function emulatorSetup(loc) {
  const host = loc.hostname;
  return {
    authUrl: `http://${host}:9099`,
    firestoreHost: host,
    firestorePort: 8080,
    config: {
      apiKey: 'demo-api-key',
      authDomain: 'demo-bahikhaata.firebaseapp.com',
      projectId: 'demo-bahikhaata',
      appId: 'demo-app',
    },
  };
}
