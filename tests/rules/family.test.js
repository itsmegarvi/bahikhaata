// Emulator tests for family sharing (Task 15): invites, joining through the real
// ensureHousehold path, scoped reads, removal and revoking, against the real firestore.rules.
// Every denial is paired with an allowed case. Run with `npm run test:rules`.
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import {
  initDb, ensureHousehold, addExpense, updateExpense, deleteExpense, listenExpenses,
  inviteMember, listInvites, revokeInvite, listMembers, removeMember, setDefaultVisibility,
  joinInvitedHousehold, startOwnHousehold, householdFootprint,
} from '../../src/db.js';
import { joinWarning } from '../../src/family.js';
import { deleteApp, initializeApp } from 'firebase/app';

const { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc, writeBatch, setLogLevel } = fs;

let testEnv;

// A fresh rules-enforced client (empty cache) signed in as `uid`, wired into src/db.js.
function signInAs(uid, { email = `${uid}@example.com`, emailVerified = true, displayName = uid } = {}) {
  const db = testEnv
    .authenticatedContext(uid, { email, email_verified: emailVerified, name: displayName })
    .firestore();
  initDb(fs, db);
  return { user: { uid, email, emailVerified, displayName }, db };
}

const raw = async (fn) => {
  let out;
  await testEnv.withSecurityRulesDisabled(async (ctx) => { out = await fn(ctx.firestore()); });
  return out;
};
const rawDoc = (...p) => raw(async (db) => (await getDoc(doc(db, ...p))).data());
const householdCount = () => raw(async (db) => (await getDocs(collection(db, 'households'))).size);

// Resolves with the first snapshot a db.js listener delivers, or rejects with its error.
function nextRows(listen) {
  return new Promise((resolve, reject) => {
    const unsub = listen((rows) => { resolve(rows); queueMicrotask(() => unsub()); }, reject);
  });
}
const rowsAs = async (uid, scope, hid) => {
  signInAs(uid);
  return nextRows((cb, err) => listenExpenses(hid, scope, uid, cb, err));
};
const notes = (rows) => rows.map((r) => r.note).sort();
const exp = (o = {}) => ({ type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'c1', ...o });
const ADMIN_EMAIL = 'admin@example.com';
// R27: an invited brand-new user is never joined by sign-in; they get the join card (newUser)
// and join by tapping Join (joinInvitedHousehold) on the first listed invite.
async function joinViaCard(user) {
  const card = await ensureHousehold(user);
  assert.equal(card.newUser, true);
  return joinInvitedHousehold(user, card.pendingInvites[0]);
}

before(async () => {
  setLogLevel('silent');
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-bahikhaata',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(async () => { await testEnv?.cleanup(); });

// The admin signs in first (creating the household through ensureHousehold) and logs one
// private and one shared expense; then invites B, who joins through ensureHousehold and logs
// one private and one shared expense.
let hid;
let ids;
beforeEach(async () => {
  await testEnv.clearFirestore();
  ids = {};
  const { user: admin } = signInAs('admin', { displayName: 'Admin' });
  ({ hid } = await ensureHousehold(admin));
  ids.adminPrivate = await addExpense(hid, exp({ note: 'admin private', visibility: 'private' }), 'admin');
  ids.adminShared = await addExpense(hid, exp({ note: 'admin shared', visibility: 'shared' }), 'admin');
  assert.deepEqual(await inviteMember(hid, 'b@example.com', ADMIN_EMAIL), { status: 'invited', email: 'b@example.com' });

  const { user: b } = signInAs('bee', { email: 'b@example.com', displayName: 'Bee' });
  const joined = await joinViaCard(b); // edited by R27: joining is explicit
  assert.deepEqual(joined, { hid, role: 'member' });
  ids.bPrivate = await addExpense(hid, exp({ note: 'b private', visibility: 'private' }), 'bee');
  ids.bShared = await addExpense(hid, exp({ note: 'b shared', visibility: 'shared' }), 'bee');
});

describe('invites', () => {
  // Edited by R27: the invite also stores the inviting admin's verified email.
  test('inviteMember writes exactly {email, hid, invitedBy, invitedByEmail, createdAt}; joining consumed the invite', async () => {
    signInAs('admin');
    await inviteMember(hid, 'c@example.com', 'Admin@Example.com');
    const inv = await rawDoc('households', hid, 'invites', 'c@example.com');
    assert.deepEqual(Object.keys(inv).sort(), ['createdAt', 'email', 'hid', 'invitedBy', 'invitedByEmail']);
    assert.equal(inv.invitedBy, 'admin');
    assert.equal(inv.invitedByEmail, 'admin@example.com');
    assert.equal(inv.hid, hid);
    assert.equal(await rawDoc('households', hid, 'invites', 'b@example.com'), undefined); // single-use
    assert.deepEqual(await rawDoc('households', hid, 'members', 'bee'), {
      displayName: 'Bee', defaultVisibility: 'private', role: 'member',
    });
  });

  test('inviting an email with a pending invite reports already-invited and writes nothing new', async () => {
    signInAs('admin');
    await inviteMember(hid, 'c@example.com', ADMIN_EMAIL);
    const before = await rawDoc('households', hid, 'invites', 'c@example.com');
    assert.deepEqual(await inviteMember(hid, 'C@Example.com', ADMIN_EMAIL), { status: 'already-invited', email: 'c@example.com' });
    assert.deepEqual(await rawDoc('households', hid, 'invites', 'c@example.com'), before);
  });

  test('a member cannot invite (denied); the admin can (allowed)', async () => {
    signInAs('bee', { email: 'b@example.com' });
    await assertFails(inviteMember(hid, 'x@example.com', 'b@example.com'));
    signInAs('admin');
    await assertSucceeds(inviteMember(hid, 'x@example.com', ADMIN_EMAIL));
  });

  test('listInvites: the admin sees pending invites (allowed); a member cannot list them (denied)', async () => {
    signInAs('admin');
    await inviteMember(hid, 'c@example.com', ADMIN_EMAIL);
    await inviteMember(hid, 'd@example.com', ADMIN_EMAIL);
    const pending = await nextRows((cb, err) => listInvites(hid, cb, err));
    assert.deepEqual(pending.map((i) => i.email).sort(), ['c@example.com', 'd@example.com']);
    signInAs('bee', { email: 'b@example.com' });
    await assert.rejects(nextRows((cb, err) => listInvites(hid, cb, err)), /permission/i);
  });

  test('an invite typed in mixed case is stored lowercased, and a mixed-case account joins with it', async () => {
    signInAs('admin');
    await inviteMember(hid, ' Dee@Example.COM ', ADMIN_EMAIL);
    assert.ok(await rawDoc('households', hid, 'invites', 'dee@example.com'));
    const { user: d } = signInAs('dee', { email: 'DEE@example.com' });
    assert.deepEqual(await joinViaCard(d), { hid, role: 'member' });
  });

  test('revokeInvite stops a pending invite from being used; an unrevoked one still works', async () => {
    signInAs('admin');
    await inviteMember(hid, 'd@example.com', ADMIN_EMAIL);
    await inviteMember(hid, 'e@example.com', ADMIN_EMAIL);
    await revokeInvite(hid, 'D@example.com');
    assert.deepEqual((await nextRows((cb, err) => listInvites(hid, cb, err))).map((i) => i.email), ['e@example.com']);

    const { user: d } = signInAs('dee', { email: 'd@example.com' });
    const dh = await ensureHousehold(d);
    assert.notEqual(dh.hid, hid); // their own household instead
    assert.equal(dh.role, 'admin');
    await assertFails(getDoc(doc(signInAs('dee', { email: 'd@example.com' }).db, 'households', hid)));

    const { user: e } = signInAs('eve', { email: 'e@example.com' });
    assert.deepEqual(await joinViaCard(e), { hid, role: 'member' });
  });

  test('a member cannot revoke an invite (denied); the admin can (allowed)', async () => {
    signInAs('admin');
    await inviteMember(hid, 'd@example.com', ADMIN_EMAIL);
    signInAs('bee', { email: 'b@example.com' });
    await assertFails(revokeInvite(hid, 'd@example.com'));
    signInAs('admin');
    await assertSucceeds(revokeInvite(hid, 'd@example.com'));
  });

  test('an unverified email cannot join even with an invite; once verified it can', async () => {
    signInAs('admin');
    await inviteMember(hid, 'u@example.com', ADMIN_EMAIL);

    // The real path skips the invite and gives them their own household.
    const { user: u, db: udb } = signInAs('unv', { email: 'u@example.com', emailVerified: false });
    const uh = await ensureHousehold(u);
    assert.notEqual(uh.hid, hid);
    // A hand-built join batch is denied by the rules.
    const batch = writeBatch(udb);
    batch.set(doc(udb, 'households', hid, 'members', 'unv'), { displayName: 'U', defaultVisibility: 'private', role: 'member' });
    batch.delete(doc(udb, 'households', hid, 'invites', 'u@example.com'));
    await assertFails(batch.commit());
    assert.ok(await rawDoc('households', hid, 'invites', 'u@example.com')); // still pending

    // The same invite works for a verified account that has not signed in before.
    const { user: v } = signInAs('ver', { email: 'u@example.com', emailVerified: true });
    assert.deepEqual(await joinViaCard(v), { hid, role: 'member' });
  });
});

describe('scoped reads after joining', () => {
  test('the admin sees all four under Everyone', async () => {
    assert.deepEqual(notes(await rowsAs('admin', 'everyone', hid)), ['admin private', 'admin shared', 'b private', 'b shared']);
  });

  test("B's mine returns both of B's; B's shared returns only the shared ones", async () => {
    assert.deepEqual(notes(await rowsAs('bee', 'mine', hid)), ['b private', 'b shared']);
    assert.deepEqual(notes(await rowsAs('bee', 'shared', hid)), ['admin shared', 'b shared']);
  });

  test("the admin's shared returns only the shared ones", async () => {
    assert.deepEqual(notes(await rowsAs('admin', 'shared', hid)), ['admin shared', 'b shared']);
  });

  test("B cannot read the admin's private expense (denied) but can read the admin's shared one (allowed)", async () => {
    const { db } = signInAs('bee', { email: 'b@example.com' });
    await assertFails(getDoc(doc(db, 'households', hid, 'expenses', ids.adminPrivate)));
    await assertSucceeds(getDoc(doc(db, 'households', hid, 'expenses', ids.adminShared)));
  });

  test('B cannot run the Everyone query (denied); the admin can (allowed)', async () => {
    await assert.rejects(rowsAs('bee', 'everyone', hid), /permission/i);
    await assert.doesNotReject(rowsAs('admin', 'everyone', hid));
  });

  test('B cannot list members docs (denied) but reads their own (allowed); the admin lists them all', async () => {
    const { db } = signInAs('bee', { email: 'b@example.com' });
    await assertFails(getDocs(collection(db, 'households', hid, 'members')));
    await assertFails(getDoc(doc(db, 'households', hid, 'members', 'admin')));
    await assertSucceeds(getDoc(doc(db, 'households', hid, 'members', 'bee')));
    signInAs('bee', { email: 'b@example.com' }); // empty cache: no cached own doc to serve first
    await assert.rejects(nextRows((cb, err) => listMembers(hid, cb, err)), /permission/i);

    signInAs('admin');
    const members = await nextRows((cb, err) => listMembers(hid, cb, err));
    assert.deepEqual(
      members.map(({ uid, displayName, role }) => ({ uid, displayName, role })).sort((a, b) => a.uid.localeCompare(b.uid)),
      [{ uid: 'admin', displayName: 'Admin', role: 'admin' }, { uid: 'bee', displayName: 'Bee', role: 'member' }],
    );
  });

  test("the admin cannot update or delete B's expenses (denied); B can (allowed)", async () => {
    signInAs('admin');
    await assertFails(updateExpense(hid, ids.bPrivate, { note: 'admin edit' }));
    await assertFails(deleteExpense(hid, ids.bShared, 'manual'));
    const { db } = signInAs('admin');
    await assertFails(updateDoc(doc(db, 'households', hid, 'expenses', ids.bShared), { visibility: 'private' }));
    await assertFails(deleteDoc(doc(db, 'households', hid, 'expenses', ids.bPrivate)));

    signInAs('bee', { email: 'b@example.com' });
    await assertSucceeds(updateExpense(hid, ids.bPrivate, { note: 'b edit' }));
    await assertSucceeds(deleteExpense(hid, ids.bShared, 'manual'));
  });

  test('a third user C with no invite gets their own household and can read nothing in the first', async () => {
    const { user: c } = signInAs('cy', { email: 'c@example.com' });
    const ch = await ensureHousehold(c);
    assert.notEqual(ch.hid, hid);
    assert.equal(ch.role, 'admin');
    // C can read their own household (allowed) ...
    await assertSucceeds(getDoc(doc(signInAs('cy', { email: 'c@example.com' }).db, 'households', ch.hid)));
    // ... and nothing in the first one (denied).
    const { db } = signInAs('cy', { email: 'c@example.com' });
    await assertFails(getDoc(doc(db, 'households', hid)));
    await assertFails(getDoc(doc(db, 'households', hid, 'expenses', ids.adminShared)));
    await assertFails(getDoc(doc(db, 'households', hid, 'expenses', ids.bPrivate)));
    await assertFails(getDocs(collection(db, 'households', hid, 'members')));
    await assertFails(getDocs(collection(db, 'households', hid, 'invites')));
    await assertFails(getDocs(collection(db, 'households', hid, 'categories')));
    for (const scope of ['mine', 'shared', 'everyone']) {
      if (scope === 'mine') {
        // The mine query is allowed but returns nothing: C owns nothing there.
        assert.deepEqual(await rowsAs('cy', 'mine', hid), []);
      } else {
        await assert.rejects(rowsAs('cy', scope, hid), /permission/i, scope);
      }
    }
  });
});

describe('default visibility', () => {
  test('setDefaultVisibility changes the default new expenses get; another user cannot change it', async () => {
    signInAs('bee', { email: 'b@example.com' });
    await setDefaultVisibility(hid, 'bee', 'shared');
    assert.equal((await rawDoc('households', hid, 'members', 'bee')).defaultVisibility, 'shared');
    const id = await addExpense(hid, exp({ note: 'defaulted' }), 'bee');
    assert.equal((await rawDoc('households', hid, 'expenses', id)).visibility, 'shared');
    await assert.rejects(setDefaultVisibility(hid, 'bee', 'everyone'), /private|shared/);

    signInAs('admin');
    await assertFails(setDefaultVisibility(hid, 'bee', 'private'));
    await assertSucceeds(setDefaultVisibility(hid, 'admin', 'shared'));
  });
});

describe('removeMember', () => {
  test('a member cannot remove anyone (denied); the admin cannot remove themselves (denied)', async () => {
    signInAs('bee', { email: 'b@example.com' });
    await assertFails(removeMember(hid, 'admin'));
    signInAs('admin');
    await assertFails(removeMember(hid, 'admin'));
  });

  // Edited by ruling R26: a removed member no longer rejoins silently on sign-in; a fresh invite
  // now surfaces as pendingInvite (the join card) and joinInvitedHousehold does the join.
  test('after removal B cannot read shared expenses, cannot rejoin without an invite, and rejoins with a fresh one', async () => {
    // Before removal B reads the shared expenses (allowed).
    assert.equal((await rowsAs('bee', 'shared', hid)).length, 2);

    signInAs('admin');
    await removeMember(hid, 'bee');
    assert.equal(await rawDoc('households', hid, 'members', 'bee'), undefined);

    // Denied: shared expenses, the admin's shared expense, the household doc.
    await assert.rejects(rowsAs('bee', 'shared', hid), /permission/i);
    const { db } = signInAs('bee', { email: 'b@example.com' });
    await assertFails(getDoc(doc(db, 'households', hid, 'expenses', ids.adminShared)));
    await assertFails(getDoc(doc(db, 'households', hid)));
    // Their past expenses stay in the household, visible to the admin.
    assert.deepEqual(notes(await rowsAs('admin', 'everyone', hid)), ['admin private', 'admin shared', 'b private', 'b shared']);

    // Denied: rejoining without an invite (the rules need a pending invite).
    const { db: bdb } = signInAs('bee', { email: 'b@example.com' });
    await assertFails(setDoc(doc(bdb, 'households', hid, 'members', 'bee'), { displayName: 'Bee', defaultVisibility: 'private', role: 'member' }));

    // Allowed: after a fresh invite, B is offered the join card and joins.
    signInAs('admin');
    await inviteMember(hid, 'b@example.com', ADMIN_EMAIL);
    const { user: b } = signInAs('bee', { email: 'b@example.com', displayName: 'Bee' });
    const res = await ensureHousehold(b);
    assert.deepEqual(res, { hid: null, role: null, removed: true, pendingInvites: [{ hid, email: 'b@example.com', invitedByEmail: ADMIN_EMAIL }] });
    assert.deepEqual(await joinInvitedHousehold(b, res.pendingInvites[0]), { hid, role: 'member' });
    assert.equal((await rowsAs('bee', 'shared', hid)).length, 2);
  });

  // I1 (final review): a removed member must not rewrite their old rows into the shared view.
  test('a removed member cannot update their old expense or import record (denied); a member can (allowed); owner delete still works', async () => {
    await raw((db) => setDoc(doc(db, 'households', hid, 'imports', 'imp1'), { ownerUid: 'bee', fileName: 'a.pdf', createdAt: 1 }));
    // Allowed while B is a member.
    const { db: before } = signInAs('bee', { email: 'b@example.com' });
    await assertSucceeds(updateDoc(doc(before, 'households', hid, 'expenses', ids.bPrivate), { note: 'edited' }));
    await assertSucceeds(updateDoc(doc(before, 'households', hid, 'imports', 'imp1'), { fileName: 'b.pdf' }));

    signInAs('admin');
    await removeMember(hid, 'bee');

    // Denied after removal: flipping the old private row to shared with new text, editing the import.
    const { db: bdb } = signInAs('bee', { email: 'b@example.com' });
    await assertFails(updateDoc(doc(bdb, 'households', hid, 'expenses', ids.bPrivate), { visibility: 'shared', note: 'spam', amountPaise: 999 }));
    await assertFails(updateDoc(doc(bdb, 'households', hid, 'imports', 'imp1'), { fileName: 'c.pdf' }));
    assert.equal((await rawDoc('households', hid, 'expenses', ids.bPrivate)).visibility, 'private');
    // Still allowed: the owner reads and deletes their own old rows.
    await assertSucceeds(getDoc(doc(bdb, 'households', hid, 'expenses', ids.bPrivate)));
    await assertSucceeds(deleteDoc(doc(bdb, 'households', hid, 'expenses', ids.bShared)));
  });

  test('a removed member with no invite gets the removed state and no silent household; a fresh invite then shows as pendingInvite', async () => {
    signInAs('admin');
    await removeMember(hid, 'bee');
    const before = await householdCount();
    const { user: b } = signInAs('bee', { email: 'b@example.com', displayName: 'Bee' });
    assert.deepEqual(await ensureHousehold(b), { hid: null, role: null, removed: true });
    assert.equal(await householdCount(), before); // nothing created
    assert.deepEqual(await rawDoc('users', 'bee'), { hid }); // pointer untouched

    signInAs('admin');
    await inviteMember(hid, 'b@example.com', ADMIN_EMAIL);
    const again = signInAs('bee', { email: 'b@example.com', displayName: 'Bee' });
    assert.deepEqual(await ensureHousehold(again.user), { hid: null, role: null, removed: true, pendingInvites: [{ hid, email: 'b@example.com', invitedByEmail: ADMIN_EMAIL }] });
    assert.ok(await rawDoc('households', hid, 'invites', 'b@example.com')); // not consumed until Join
  });

  test('"Start my own household" (startOwnHousehold) creates a household for a removed member', async () => {
    signInAs('admin');
    await removeMember(hid, 'bee');
    const { user: b } = signInAs('bee', { email: 'b@example.com', displayName: 'Bee' });
    const own = await startOwnHousehold(b);
    assert.notEqual(own.hid, hid);
    assert.equal(own.role, 'admin');
    assert.deepEqual(await rawDoc('users', 'bee'), { hid: own.hid });
    assert.equal((await rawDoc('households', own.hid)).adminUid, 'bee');
    // A second call (two taps, two tabs) returns the same household.
    signInAs('bee', { email: 'b@example.com' });
    assert.deepEqual(await startOwnHousehold(b), own);
    assert.deepEqual(await ensureHousehold(b), own);
  });
});

describe('join card: signed in before being invited (R26)', () => {
  // Fay signs in first, gets her own household and logs a private expense; then the admin invites her.
  async function soloThenInvited() {
    const { user: fay } = signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const own = await ensureHousehold(fay);
    assert.equal(own.role, 'admin');
    const soloId = await addExpense(own.hid, exp({ note: 'fay solo private', visibility: 'private' }), 'fay');
    signInAs('admin');
    await inviteMember(hid, 'F@example.com', ADMIN_EMAIL);
    return { fay, own, soloId };
  }

  test('ensureHousehold offers the invite without switching; Join moves her; the old household stays hers', async () => {
    const { fay, own, soloId } = await soloThenInvited();

    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const res = await ensureHousehold(fay);
    assert.deepEqual(res, { hid: own.hid, role: 'admin', pendingInvites: [{ hid, email: 'f@example.com', invitedByEmail: ADMIN_EMAIL }] });
    assert.deepEqual(await rawDoc('users', 'fay'), { hid: own.hid }); // not switched
    await assertFails(getDoc(doc(signInAs('fay', { email: 'f@example.com' }).db, 'households', hid, 'expenses', ids.adminShared)));

    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    assert.deepEqual(await joinInvitedHousehold(fay, res.pendingInvites[0]), { hid, role: 'member' });
    assert.deepEqual(await rawDoc('users', 'fay'), { hid });
    assert.deepEqual(await rawDoc('households', hid, 'members', 'fay'), { displayName: 'Fay', defaultVisibility: 'private', role: 'member' });
    assert.equal(await rawDoc('households', hid, 'invites', 'f@example.com'), undefined); // consumed

    // The new household's shared expenses are readable; private ones are not.
    assert.deepEqual(notes(await rowsAs('fay', 'shared', hid)), ['admin shared', 'b shared']);
    await assertFails(getDoc(doc(signInAs('fay', { email: 'f@example.com' }).db, 'households', hid, 'expenses', ids.adminPrivate)));
    // The old household's expense is still hers only: she reads it, nobody in the new household can.
    await assertSucceeds(getDoc(doc(signInAs('fay', { email: 'f@example.com' }).db, 'households', own.hid, 'expenses', soloId)));
    await assertFails(getDoc(doc(signInAs('admin').db, 'households', own.hid, 'expenses', soloId)));
    await assertFails(getDoc(doc(signInAs('bee', { email: 'b@example.com' }).db, 'households', own.hid, 'expenses', soloId)));

    // Next sign-in: the new household, no pending invite.
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    assert.deepEqual(await ensureHousehold(fay), { hid, role: 'member' });
  });

  test('"Not now" changes nothing: the next ensureHousehold offers the same invite again', async () => {
    const { fay, own } = await soloThenInvited();
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const first = await ensureHousehold(fay);
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    assert.deepEqual(await ensureHousehold(fay), first);
    assert.equal(first.hid, own.hid);
  });

  test('an unverified email does not get pendingInvite (and cannot join); once verified it does', async () => {
    const { user: un } = signInAs('una', { email: 'u@example.com', emailVerified: false });
    const own = await ensureHousehold(un);
    signInAs('admin');
    await inviteMember(hid, 'u@example.com', ADMIN_EMAIL);
    signInAs('una', { email: 'u@example.com', emailVerified: false });
    assert.deepEqual(await ensureHousehold(un), own);
    signInAs('una', { email: 'u@example.com', emailVerified: false });
    await assert.rejects(joinInvitedHousehold(un, { hid, email: 'u@example.com' }));
    assert.ok(await rawDoc('households', hid, 'invites', 'u@example.com'));

    const { user: ver } = signInAs('una', { email: 'u@example.com', emailVerified: true });
    assert.deepEqual(await ensureHousehold(ver), { ...own, pendingInvites: [{ hid, email: 'u@example.com', invitedByEmail: ADMIN_EMAIL }] });
  });

  test("an invite for the user's current household is ignored", async () => {
    signInAs('admin');
    await inviteMember(hid, 'b@example.com', ADMIN_EMAIL); // B is already a member here
    const { user: b } = signInAs('bee', { email: 'b@example.com', displayName: 'Bee' });
    assert.deepEqual(await ensureHousehold(b), { hid, role: 'member' });
  });

  test('an invite for another household is found even when one for the current household also exists', async () => {
    const { fay, own } = await soloThenInvited();
    // Fay (admin of her own household) has an invite to her own household too.
    signInAs('fay', { email: 'f@example.com' });
    await inviteMember(own.hid, 'f@example.com', 'f@example.com');
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    assert.deepEqual(await ensureHousehold(fay), { ...own, pendingInvites: [{ hid, email: 'f@example.com', invitedByEmail: ADMIN_EMAIL }] });
  });

  test('joinInvitedHousehold fails clearly when the invite was revoked, and changes nothing', async () => {
    const { fay, own } = await soloThenInvited();
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const { pendingInvites: [pendingInvite] } = await ensureHousehold(fay);
    signInAs('admin');
    await revokeInvite(hid, 'f@example.com');
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    await assert.rejects(joinInvitedHousehold(fay, pendingInvite), (err) => err.code === 'invite-gone' && /no longer/i.test(err.message));
    assert.deepEqual(await rawDoc('users', 'fay'), { hid: own.hid });
    assert.equal(await rawDoc('households', hid, 'members', 'fay'), undefined);
  });

  test('two tabs tapping Join at once leave one membership and consume the invite once', async () => {
    const { fay } = await soloThenInvited();
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const { pendingInvites: [pendingInvite] } = await ensureHousehold(fay);
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const first = joinInvitedHousehold(fay, pendingInvite);
    signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const second = joinInvitedHousehold(fay, pendingInvite);
    assert.deepEqual(await Promise.all([first, second]), [{ hid, role: 'member' }, { hid, role: 'member' }]);
    assert.deepEqual(await rawDoc('households', hid, 'members', 'fay'), { displayName: 'Fay', defaultVisibility: 'private', role: 'member' });
    assert.deepEqual(await rawDoc('users', 'fay'), { hid });
    assert.equal(await raw(async (db) => (await getDocs(collection(db, 'households', hid, 'invites'))).size), 0);
  });
});

describe('join card warning: household footprint read from the server (R26 re-review)', () => {
  // A modular client with a cache that survives its listeners (LRU garbage collection), like the
  // app's persistent cache: a later listener on a synced query is first served from that cache.
  const apps = [];
  function warmClient(uid, email) {
    const app = initializeApp({ projectId: 'demo-bahikhaata', apiKey: 'demo-key' }, `warm-${uid}-${apps.length}`);
    apps.push(app);
    const db = fs.initializeFirestore(app, { localCache: fs.memoryLocalCache({ garbageCollector: fs.memoryLruGarbageCollector() }) });
    fs.connectFirestoreEmulator(db, '127.0.0.1', 8080, { mockUserToken: { sub: uid, user_id: uid, email, email_verified: true } });
    return db;
  }
  after(async () => { for (const a of apps) await deleteApp(a); });

  test('a member who joined after the admin last synced the members list is still counted, so Join warns', async () => {
    // Fay runs her own household (admin, no expenses) and has the members list synced.
    const { user: fay } = signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const own = await ensureHousehold(fay);
    const faydb = warmClient('fay', 'f@example.com');
    initDb(fs, faydb);
    assert.deepEqual(await nextRows((cb, err) => listMembers(own.hid, cb, err)).then((r) => r.map((m) => m.uid)), ['fay']);

    // Hana joins Fay's household while Fay's app is not listening.
    signInAs('fay', { email: 'f@example.com' });
    await inviteMember(own.hid, 'h@example.com', 'f@example.com');
    const { user: hana } = signInAs('hana', { email: 'h@example.com', displayName: 'Hana' });
    assert.deepEqual(await joinViaCard(hana), { hid: own.hid, role: 'member' });

    // Fay's app computes the footprint with its warm cache.
    initDb(fs, faydb);
    const fp = await householdFootprint(own.hid, 'fay');
    assert.deepEqual(fp, { ownExpenses: 0, otherMembers: 1 });
    assert.match(joinWarning(fp), /Other people are in your current household/);
  });

  test('a footprint that cannot be read from the server is unknown, and Join warns', async () => {
    const { user: fay } = signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const own = await ensureHousehold(fay);
    const faydb = warmClient('fay', 'f@example.com');
    initDb(fs, faydb);
    await nextRows((cb, err) => listMembers(own.hid, cb, err)); // warm cache: just Fay
    await fs.disableNetwork(faydb);
    const fp = await householdFootprint(own.hid, 'fay');
    assert.deepEqual(fp, { ownExpenses: null, otherMembers: null });
    assert.match(joinWarning(fp), /could not check your current household/);
  });

  test('a member (not the admin) cannot read the members list: unknown, so Join warns', async () => {
    signInAs('bee', { email: 'b@example.com' });
    const fp = await householdFootprint(hid, 'bee');
    assert.deepEqual(fp, { ownExpenses: 2, otherMembers: null });
    assert.match(joinWarning(fp), /could not check/);
  });

  test('the only member with no expenses: an empty footprint, no warning', async () => {
    const { user: fay } = signInAs('fay', { email: 'f@example.com', displayName: 'Fay' });
    const own = await ensureHousehold(fay);
    const fp = await householdFootprint(own.hid, 'fay');
    assert.deepEqual(fp, { ownExpenses: 0, otherMembers: 0 });
    assert.equal(joinWarning(fp), null);
  });
});
