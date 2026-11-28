// ensureHousehold on the removed path (stale users/{uid} pointer): when the invite lookup fails
// (any error), the result is still the removed state, never a throw, so the app never falls back
// to the cached old household. A fake Firestore API stands in for the SDK (initDb takes the API).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initDb, ensureHousehold } from '../src/db.js';

const snap = (data) => ({ exists: () => Boolean(data), data: () => data, metadata: { fromCache: false } });

function fakeFs(inviteError) {
  return {
    doc: (_db, ...path) => ({ path: path.join('/') }),
    getDoc: async (ref) => (ref.path === 'users/u1' ? snap({ hid: 'old' }) : snap(null)), // members doc gone
    collectionGroup: () => ({}),
    where: () => ({}),
    limit: () => ({}),
    query: () => ({}),
    getDocsFromServer: async () => { throw inviteError; },
    runTransaction: async () => { throw new Error('must not create or join anything'); },
    collection: () => ({}),
  };
}

const user = { uid: 'u1', email: 'u1@example.com', emailVerified: true };

for (const code of ['unavailable', 'permission-denied', undefined]) {
  test(`removed member whose invite lookup fails (${code || 'plain error'}) gets the removed state`, async () => {
    initDb(fakeFs(Object.assign(new Error('lookup failed'), code ? { code } : {})), {});
    assert.deepEqual(await ensureHousehold(user), { hid: null, role: null, removed: true });
  });
}
