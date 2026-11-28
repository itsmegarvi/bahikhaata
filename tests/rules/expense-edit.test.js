// Emulator tests for the Task 5 data-layer additions: clearing fields on update (null ->
// deleteField), restoring a deleted expense (undo), and the member listener.
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import {
  initDb, addExpense, updateExpense, deleteExpense, restoreExpense, listenExpenses, listenMember,
} from '../../src/db.js';

const { doc, getDoc, setDoc, setLogLevel } = fs;
const HID = 'h1';
let testEnv;

function as(uid) {
  initDb(fs, testEnv.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true }).firestore());
}
const raw = async (fn) => {
  let out;
  await testEnv.withSecurityRulesDisabled(async (ctx) => { out = await fn(ctx.firestore()); });
  return out;
};
const rawDoc = (...p) => raw(async (db) => (await getDoc(doc(db, ...p))).data());
function nextValue(listen) {
  return new Promise((resolve, reject) => {
    const unsub = listen((v) => { resolve(v); queueMicrotask(() => unsub()); }, reject);
  });
}
const exp = (o = {}) => ({ type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'c1', visibility: 'private', ...o });

before(async () => {
  setLogLevel('silent');
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-bahikhaata',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(async () => { await testEnv?.cleanup(); });

beforeEach(async () => {
  await testEnv.clearFirestore();
  await raw(async (db) => {
    await setDoc(doc(db, 'households', HID), { adminUid: 'admin', name: 'Home', createdAt: 1 });
    await setDoc(doc(db, 'households', HID, 'members', 'admin'), { displayName: 'A', defaultVisibility: 'private', role: 'admin' });
    await setDoc(doc(db, 'households', HID, 'members', 'cy'), { displayName: 'C', defaultVisibility: 'shared', role: 'member' });
  });
});

describe('updateExpense clearing fields', () => {
  test('null removes note, merchant and subcategoryId; other fields untouched', async () => {
    as('cy');
    const id = await addExpense(HID, exp({ note: 'dinner', merchant: 'Zomato', subcategoryId: 's1' }), 'cy');
    await updateExpense(HID, id, { note: null, merchant: null, subcategoryId: null, amountPaise: 30000 });
    const d = await rawDoc('households', HID, 'expenses', id);
    assert.ok(!('note' in d), 'note gone');
    assert.ok(!('merchant' in d), 'merchant gone');
    assert.ok(!('subcategoryId' in d), 'subcategoryId gone');
    assert.equal(d.amountPaise, 30000);
    assert.equal(d.categoryId, 'c1');
  });

  test('null on a required field throws before writing', async () => {
    as('cy');
    const id = await addExpense(HID, exp(), 'cy');
    await assert.rejects(updateExpense(HID, id, { amountPaise: null }), /cannot be cleared/);
    await assert.rejects(updateExpense(HID, id, { categoryId: null }), /cannot be cleared/);
    assert.equal((await rawDoc('households', HID, 'expenses', id)).amountPaise, 25000);
  });
});

describe('restoreExpense (undo delete)', () => {
  test('a deleted manual expense comes back with the same id, owner and createdAt', async () => {
    as('cy');
    const id = await addExpense(HID, exp({ note: 'n' }), 'cy');
    const [row] = await nextValue((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err));
    await deleteExpense(HID, id);
    assert.equal(await rawDoc('households', HID, 'expenses', id), undefined);
    await restoreExpense(HID, row);
    const d = await rawDoc('households', HID, 'expenses', id);
    assert.equal(d.ownerUid, 'cy');
    assert.equal(d.source, 'manual');
    assert.equal(d.note, 'n');
    assert.equal(d.createdAt, row.createdAt);
    assert.ok(!('id' in d));
  });

  // M1 (final review): a tombstone of a shared row must not stay readable by the household.
  test('deleting a shared imported row makes the tombstone private; undo makes it shared again', async () => {
    await raw((db) => setDoc(doc(db, 'households', HID, 'expenses', 'imp2'), {
      ...exp(), visibility: 'shared', merchant: 'Pharmacy', ownerUid: 'cy', source: 'import', refKey: 'k2', createdAt: 1, updatedAt: 1,
    }));
    as('cy');
    const [row] = (await nextValue((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err))).filter((r) => r.id === 'imp2');
    await deleteExpense(HID, 'imp2', row);
    let d = await rawDoc('households', HID, 'expenses', 'imp2');
    assert.equal(d.deleted, true);
    assert.equal(d.visibility, 'private');
    assert.equal(d.refKey, 'k2');
    await restoreExpense(HID, row);
    d = await rawDoc('households', HID, 'expenses', 'imp2');
    assert.ok(!('deleted' in d));
    assert.equal(d.visibility, 'shared');
  });

  test('a tombstoned import is un-tombstoned and listed again', async () => {
    await raw((db) => setDoc(doc(db, 'households', HID, 'expenses', 'imp1'), {
      ...exp(), ownerUid: 'cy', source: 'import', refKey: 'k1', createdAt: 1, updatedAt: 1,
    }));
    as('cy');
    const [row] = await nextValue((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err));
    await deleteExpense(HID, 'imp1');
    await restoreExpense(HID, row);
    const d = await rawDoc('households', HID, 'expenses', 'imp1');
    assert.ok(!('deleted' in d));
    assert.equal(d.refKey, 'k1');
    const rows = await nextValue((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err));
    assert.deepEqual(rows.map((r) => r.id), ['imp1']);
  });

  test('delete with a known source then an immediate undo (no await between) keeps the row', async () => {
    as('cy');
    const id = await addExpense(HID, exp(), 'cy');
    const [row] = await nextValue((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err));
    const del = deleteExpense(HID, id, row.source);
    const undo = restoreExpense(HID, row);
    await Promise.all([del, undo]);
    assert.equal((await rawDoc('households', HID, 'expenses', id)).amountPaise, 25000);
  });

  test('another member cannot restore someone else\'s deleted expense', async () => {
    as('cy');
    const id = await addExpense(HID, exp({ visibility: 'shared' }), 'cy');
    const [row] = await nextValue((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err));
    await deleteExpense(HID, id);
    as('admin');
    await assert.rejects(restoreExpense(HID, row));
  });
});

describe('listenMember', () => {
  test('delivers the signed-in member doc', async () => {
    as('cy');
    const m = await nextValue((cb, err) => listenMember(HID, 'cy', cb, err));
    assert.equal(m.defaultVisibility, 'shared');
    assert.equal(m.role, 'member');
  });
});
