// Google sign-in via Firebase Auth, the same way Shelfmark does it on GitHub Pages:
// try a popup first, fall back to a full-page redirect where popups are blocked or
// unsupported (some installed-PWA and in-app browser contexts).
import { initializeApp } from '../vendor/firebase/13.3.0/firebase-app.js';
import {
  GoogleAuthProvider,
  connectAuthEmulator,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut as firebaseSignOut,
} from '../vendor/firebase/13.3.0/firebase-auth.js';

const REDIRECT_FALLBACK = [
  'auth/popup-blocked',
  'auth/operation-not-supported-in-this-environment',
  'auth/cancelled-popup-request',
];

let auth = null;

// True for a real config (saved in the app, src/config.js) rather than none or placeholders.
export function isConfigured(config) {
  return !!config
    && typeof config.apiKey === 'string'
    && config.apiKey.length > 0
    && !Object.values(config).some((v) => String(v).includes('REPLACE_WITH'));
}

// Initialise Firebase once. Returns the FirebaseApp (src/app.js hands it to Firestore).
// `emulatorUrl` (dev-only emulator mode, see src/emulator.js) points Auth at the local Auth
// emulator, whose Google popup is a fake account picker that needs no real credentials.
export function initFirebase(config, { emulatorUrl } = {}) {
  const app = initializeApp(config);
  auth = getAuth(app);
  if (emulatorUrl) connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true });
  return app;
}

// Resolves after a redirect sign-in completes; rejects with the sign-in error, if any.
export function redirectResult() {
  return getRedirectResult(auth);
}

export async function signIn() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    return cred.user;
  } catch (e) {
    if (!REDIRECT_FALLBACK.includes(e.code)) throw e;
    await signInWithRedirect(auth, provider);
    // The page navigates away; the user arrives through onUser after the redirect.
    return new Promise(() => {});
  }
}

export function signOut() {
  return firebaseSignOut(auth);
}

// Calls cb(user | null) now and on every sign-in state change. Returns an unsubscribe.
export function onUser(cb) {
  return onAuthStateChanged(auth, cb);
}
