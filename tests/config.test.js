// Firebase config entered in the app (src/config.js): parsing what the user pastes, and storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY, clearConfig, loadConfig, parseConfig, saveConfig } from '../src/config.js';

const WANT = {
  apiKey: 'AIzaTestKey',
  authDomain: 'demo-x.firebaseapp.com',
  projectId: 'demo-x',
  storageBucket: 'demo-x.firebasestorage.app',
  messagingSenderId: '123',
  appId: '1:123:web:abc',
};

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    raw: m,
  };
}

test('parses the whole snippet copied from the Firebase console', () => {
  const snippet = `// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaTestKey",
  authDomain: "demo-x.firebaseapp.com",
  projectId: "demo-x",
  storageBucket: "demo-x.firebasestorage.app",
  messagingSenderId: "123",
  appId: "1:123:web:abc"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);`;
  assert.deepEqual(parseConfig(snippet), { config: WANT });
});

test('parses single quotes, a trailing comma, and plain JSON', () => {
  const js = `{ apiKey: 'AIzaTestKey', authDomain: 'demo-x.firebaseapp.com', projectId: 'demo-x',
    storageBucket: 'demo-x.firebasestorage.app', messagingSenderId: '123', appId: '1:123:web:abc', }`;
  assert.deepEqual(parseConfig(js), { config: WANT });
  assert.deepEqual(parseConfig(JSON.stringify(WANT)), { config: WANT });
});

test('drops unknown keys and trims values', () => {
  const { config } = parseConfig(JSON.stringify({ ...WANT, projectId: ' demo-x ', evil: 'x' }));
  assert.deepEqual(config, WANT);
});

test('rejects text without an object, missing keys, and placeholders', () => {
  assert.match(parseConfig('').error, /whole firebaseConfig/);
  assert.match(parseConfig('hello { not: valid ').error, /whole firebaseConfig/);
  assert.match(parseConfig('{ this is not js }').error, /doesn't look like/);
  assert.match(parseConfig(JSON.stringify({ apiKey: 'k', projectId: 'p' })).error, /Missing authDomain, appId/);
  assert.match(parseConfig(JSON.stringify({ ...WANT, apiKey: 'REPLACE_WITH_API_KEY' })).error, /placeholder/);
});

test('save, load and clear round-trip; corrupt or invalid storage loads as null', () => {
  const s = memoryStorage();
  assert.equal(loadConfig(s), null);
  saveConfig(s, WANT);
  assert.deepEqual(loadConfig(s), WANT);
  clearConfig(s);
  assert.equal(loadConfig(s), null);
  s.setItem(STORAGE_KEY, '{oops');
  assert.equal(loadConfig(s), null);
  s.setItem(STORAGE_KEY, JSON.stringify({ apiKey: 'only' }));
  assert.equal(loadConfig(s), null);
  const blocked = { getItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  assert.equal(loadConfig(blocked), null);
  assert.doesNotThrow(() => clearConfig(blocked));
});
