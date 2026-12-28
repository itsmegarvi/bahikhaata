// Firebase web config, entered in the app and kept on this device (localStorage), so no
// project's config is committed to the repo. The config is not a secret: it only names the
// Firebase project. The Firestore security rules (firestore.rules) keep household data private.

export const STORAGE_KEY = 'bahikhaata.firebaseConfig';

const REQUIRED = ['apiKey', 'authDomain', 'projectId', 'appId'];
const OPTIONAL = ['storageBucket', 'messagingSenderId', 'measurementId', 'databaseURL'];

// Turn what the user pasted into a config object. Accepts the whole snippet from the Firebase
// console (`const firebaseConfig = { apiKey: "…", … };`), just the `{ … }` object, or JSON.
// Returns { config } or { error } with a message for the user.
export function parseConfig(text) {
  const src = String(text ?? '');
  const start = src.indexOf('{');
  const end = src.lastIndexOf('}');
  if (start < 0 || end < start) {
    return { error: 'Paste the whole firebaseConfig block, from { to }.' };
  }
  const body = src.slice(start, end + 1);
  let raw = null;
  try {
    raw = JSON.parse(body);
  } catch {
    try {
      raw = JSON.parse(objectLiteralToJson(body));
    } catch {
      return { error: 'That doesn\'t look like a firebaseConfig block. Copy it again from the Firebase console.' };
    }
  }
  return validateConfig(raw);
}

// The console snippet is a JavaScript object literal: bare keys, single or double quotes,
// maybe a trailing comma. Rewrite it as JSON. Only keys right after `{` or `,` are quoted, so
// colons inside values (appId is "1:123:web:abc") are left alone.
function objectLiteralToJson(body) {
  return body
    .replace(/'((?:[^'\\]|\\.)*)'/g, (_, s) => JSON.stringify(s.replace(/\\'/g, '\'')))
    .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
    .replace(/,\s*}/g, '}');
}

// Keep only the known keys; every required key must be a non-empty string.
export function validateConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'That doesn\'t look like a firebaseConfig block.' };
  }
  const missing = REQUIRED.filter((k) => typeof raw[k] !== 'string' || !raw[k].trim());
  if (missing.length) return { error: `Missing ${missing.join(', ')}. Copy the whole firebaseConfig block.` };
  const config = {};
  for (const k of [...REQUIRED, ...OPTIONAL]) {
    if (typeof raw[k] === 'string' && raw[k].trim()) config[k] = raw[k].trim();
  }
  if (Object.values(config).some((v) => v.includes('REPLACE_WITH'))) {
    return { error: 'That still has placeholder values. Copy the config of your own Firebase project.' };
  }
  return { config };
}

// The saved config, or null. `storage` is localStorage (injected for tests).
export function loadConfig(storage) {
  try {
    const raw = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
    return raw ? validateConfig(raw).config || null : null;
  } catch {
    return null; // storage unavailable or corrupt: ask again
  }
}

export function saveConfig(storage, config) {
  storage.setItem(STORAGE_KEY, JSON.stringify(config));
}

export function clearConfig(storage) {
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: nothing saved.
  }
}
