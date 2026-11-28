// Emulator tests for ensureHousehold (src/db.js) against the real firestore.rules.
// Run with `npm run test:rules`. Every call runs as the signed-in user, with rules on.
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import { initDb, ensureHousehold, startOwnHousehold } from '../../src/db.js';

const { collection, deleteDoc, doc, getDoc, getDocs, setDoc, setLogLevel } = fs;

const PROJECT_ID = 'demo-spendmark';

let testEnv;

// A signed-in user as src/auth.js hands it over (a Firebase User), with a matching
// rules-enforced Firestore client wired into src/db.js.
function signInAs(uid, { email = `${uid}@example.com`, emailVerified = true, displayName = uid } = {}) {
  const db = testEnv
    .authenticatedContext(uid, { email, email_verified: emailVerified, name: displayName })
    .firestore();
  initDb(fs, db);
  return { user: { uid, email, emailVerified, displayName }, db };
}

// Read raw state with rules off.
async function raw(fn) {
  let out;
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    out = await fn(ctx.firestore());
  });
  return out;
}
const rawDoc = (...path) => raw(async (db) => (await getDoc(doc(db, ...path))).data());
const householdCount = () => raw(async (db) => (await getDocs(collection(db, 'households'))).size);

async function invite(adminUid, hid, email) {
  const { db } = signInAs(adminUid);
  const id = email.toLowerCase();
  await assertSucceeds(
    setDoc(doc(db, 'households', hid, 'invites', id), { email: id, hid, invitedBy: adminUid, createdAt: 1 }),
  );
}

before(async () => {
  setLogLevel('silent');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  });
});

after(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

describe('ensureHousehold: first sign-in', () => {
  test('creates a household with the user as admin, their members doc and the users pointer', async () => {
    const { user } = signInAs('alice', { displayName: 'Alice' });
    const { hid, role } = await ensureHousehold(user);

    assert.equal(typeof hid, 'string');
    assert.ok(hid.length > 0);
    assert.equal(role, 'admin');

    const household = await rawDoc('households', hid);
    assert.equal(household.adminUid, 'alice');
    assert.equal(typeof household.name, 'string');
    assert.equal(typeof household.createdAt, 'number');

    assert.deepEqual(await rawDoc('households', hid, 'members', 'alice'), {
      displayName: 'Alice',
      defaultVisibility: 'private',
      role: 'admin',
    });
    assert.deepEqual(await rawDoc('users', 'alice'), { hid });
  });

  test('a second call returns the same hid and creates nothing new', async () => {
    const { user } = signInAs('alice');
    const first = await ensureHousehold(user);
    signInAs('alice');
    const second = await ensureHousehold(user);

    assert.deepEqual(second, first);
    assert.equal(await householdCount(), 1);
  });

  test('a user without a display name still gets a valid members doc', async () => {
    const { user } = signInAs('anon1', { displayName: null, email: 'Pat.Q@example.com' });
    const { hid } = await ensureHousehold(user);
    const m = await rawDoc('households', hid, 'members', 'anon1');
    assert.equal(m.displayName, 'Pat.Q');
  });
});

describe('ensureHousehold: invited user', () => {
  test('joins the inviting household as member, the invite is consumed, the pointer is written', async () => {
    const { user: alice } = signInAs('alice');
    const { hid } = await ensureHousehold(alice);
    await invite('alice', hid, 'bob@example.com');

    const { user: bob } = signInAs('bob', { email: 'bob@example.com', displayName: 'Bob' });
    assert.deepEqual(await ensureHousehold(bob), { hid, role: 'member' });

    assert.deepEqual(await rawDoc('households', hid, 'members', 'bob'), {
      displayName: 'Bob',
      defaultVisibility: 'private',
      role: 'member',
    });
    assert.equal(await rawDoc('households', hid, 'invites', 'bob@example.com'), undefined);
    assert.deepEqual(await rawDoc('users', 'bob'), { hid });
    assert.equal(await householdCount(), 1);

    signInAs('bob', { email: 'bob@example.com' });
    assert.deepEqual(await ensureHousehold(bob), { hid, role: 'member' });
  });

  test('matches the invite when the account email has capitals', async () => {
    const { user: alice } = signInAs('alice');
    const { hid } = await ensureHousehold(alice);
    await invite('alice', hid, 'bob@example.com');

    const { user: bob } = signInAs('bob', { email: 'Bob@Example.com' });
    assert.deepEqual(await ensureHousehold(bob), { hid, role: 'member' });
  });

  test('an unverified email does not join; the user gets their own household', async () => {
    const { user: alice } = signInAs('alice');
    const { hid } = await ensureHousehold(alice);
    await invite('alice', hid, 'bob@example.com');

    const { user: bob } = signInAs('bob', { email: 'bob@example.com', emailVerified: false });
    const res = await ensureHousehold(bob);
    assert.notEqual(res.hid, hid);
    assert.equal(res.role, 'admin');
    assert.equal(await rawDoc('households', hid, 'members', 'bob'), undefined);
  });
});

describe('ensureHousehold: second user without an invite', () => {
  test('gets their own household and is not added to anyone else', async () => {
    const { user: alice } = signInAs('alice');
    const a = await ensureHousehold(alice);

    const { user: carol } = signInAs('carol');
    const c = await ensureHousehold(carol);

    assert.notEqual(c.hid, a.hid);
    assert.equal(c.role, 'admin');
    assert.equal((await rawDoc('households', c.hid)).adminUid, 'carol');
    assert.equal(await rawDoc('households', a.hid, 'members', 'carol'), undefined);
    assert.equal(await householdCount(), 2);
  });
});

describe('ensureHousehold: stale pointer', () => {
  // Edited by ruling R26: a removed member no longer gets a household silently; ensureHousehold
  // reports { removed: true } and "Start my own household" (startOwnHousehold) creates one.
  test('a member removed by the admin is not treated as a member; they get their own household only when they ask', async () => {
    const { user: alice } = signInAs('alice');
    const { hid } = await ensureHousehold(alice);
    await invite('alice', hid, 'bob@example.com');
    const { user: bob } = signInAs('bob', { email: 'bob@example.com' });
    await ensureHousehold(bob);

    const { db: adminDb } = signInAs('alice');
    await assertSucceeds(deleteDoc(doc(adminDb, 'households', hid, 'members', 'bob')));

    signInAs('bob', { email: 'bob@example.com' });
    const before = await householdCount();
    assert.deepEqual(await ensureHousehold(bob), { hid: null, role: null, removed: true });
    assert.equal(await householdCount(), before);
    const res = await startOwnHousehold(bob);
    assert.notEqual(res.hid, hid);
    assert.equal(res.role, 'admin');
    assert.deepEqual(await rawDoc('users', 'bob'), { hid: res.hid });
  });
});

// Two devices (two Firestore clients for the same user) signing in at the same moment.
async function concurrently(uid, opts) {
  const { user } = signInAs(uid, opts);
  const first = ensureHousehold(user);
  signInAs(uid, opts);
  const second = ensureHousehold(user);
  return Promise.all([first, second]);
}

describe('ensureHousehold: concurrent first sign-in', () => {
  test('two simultaneous calls create exactly one household and agree on it', async () => {
    const [a, b] = await concurrently('alice');
    assert.deepEqual(a, b);
    assert.equal(a.role, 'admin');
    assert.equal(await householdCount(), 1);
    assert.deepEqual(await rawDoc('users', 'alice'), { hid: a.hid });
  });

  test('two simultaneous invite joins both succeed, join once and consume the invite', async () => {
    const { user: alice } = signInAs('alice');
    const { hid } = await ensureHousehold(alice);
    await invite('alice', hid, 'bob@example.com');

    const [a, b] = await concurrently('bob', { email: 'bob@example.com' });
    assert.deepEqual(a, { hid, role: 'member' });
    assert.deepEqual(b, { hid, role: 'member' });
    assert.equal(await householdCount(), 1);
    assert.equal((await rawDoc('households', hid, 'members', 'bob')).role, 'member');
    assert.equal(await rawDoc('households', hid, 'invites', 'bob@example.com'), undefined);
    assert.deepEqual(await rawDoc('users', 'bob'), { hid });
  });
});
