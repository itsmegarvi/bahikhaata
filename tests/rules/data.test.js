// Emulator tests for the Task 4 data layer (src/db.js) against the real firestore.rules.
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import {
  initDb, addExpense, updateExpense, deleteExpense, listenExpenses,
  listenCategories, saveCategory, archiveCategory,
  listenSubcategories, saveSubcategory, archiveSubcategory, seedStarterCategories,
  renameCategory, unarchiveCategory, renameSubcategory, unarchiveSubcategory,
} from '../../src/db.js';
import { starterCategories } from '../../src/seed.js';

const { doc, getDoc, getDocs, collection, setDoc, setLogLevel } = fs;
const HID = 'h1';
let testEnv;

function as(uid) {
  const db = testEnv.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true }).firestore();
  initDb(fs, db);
  return db;
}
const raw = async (fn) => {
  let out;
  await testEnv.withSecurityRulesDisabled(async (ctx) => { out = await fn(ctx.firestore()); });
  return out;
};
const rawDoc = (...p) => raw(async (db) => (await getDoc(doc(db, ...p))).data());
const rawCount = (...p) => raw(async (db) => (await getDocs(collection(db, ...p))).size);

// Resolves with the next snapshot rows (or rejects with the listener error).
function nextRows(listen) {
  return new Promise((resolve, reject) => {
    const unsub = listen((rows) => { resolve(rows); queueMicrotask(() => unsub()); }, reject);
  });
}

const exp = (o = {}) => ({ type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'c1', ...o });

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
    await setDoc(doc(db, 'households', HID, 'members', 'bob'), { displayName: 'B', defaultVisibility: 'shared', role: 'member' });
    await setDoc(doc(db, 'households', HID, 'members', 'cy'), { displayName: 'C', defaultVisibility: 'private', role: 'member' });
  });
});

describe('addExpense', () => {
  test('stamps owner, source, timestamps; visibility from member default when omitted', async () => {
    as('bob');
    const id = await addExpense(HID, exp({ merchant: 'Zomato' }), 'bob');
    const d = await rawDoc('households', HID, 'expenses', id);
    assert.equal(d.ownerUid, 'bob');
    assert.equal(d.source, 'manual');
    assert.equal(d.visibility, 'shared'); // bob's default
    assert.equal(d.merchant, 'Zomato');
    assert.equal(typeof d.createdAt, 'number');
    assert.equal(d.updatedAt, d.createdAt);
    assert.ok(!('subcategoryId' in d) && !('note' in d)); // undefined fields are not written
  });

  test('explicit visibility wins; default private for a private-default member', async () => {
    as('cy');
    const a = await addExpense(HID, exp(), 'cy');
    const b = await addExpense(HID, exp({ visibility: 'shared' }), 'cy');
    assert.equal((await rawDoc('households', HID, 'expenses', a)).visibility, 'private');
    assert.equal((await rawDoc('households', HID, 'expenses', b)).visibility, 'shared');
  });

  test('caller-supplied ownerUid/source are ignored', async () => {
    as('cy');
    const id = await addExpense(HID, exp({ ownerUid: 'bob', source: 'import' }), 'cy');
    const d = await rawDoc('households', HID, 'expenses', id);
    assert.equal(d.ownerUid, 'cy');
    assert.equal(d.source, 'manual');
  });

  test('rejects a non-integer amount', async () => {
    as('cy');
    await assert.rejects(addExpense(HID, exp({ amountPaise: 12.5 }), 'cy'));
  });
});

describe('updateExpense / deleteExpense', () => {
  test('owner updates and bumps updatedAt; ownerUid cannot be changed', async () => {
    as('cy');
    const id = await addExpense(HID, exp(), 'cy');
    const before = await rawDoc('households', HID, 'expenses', id);
    await new Promise((r) => setTimeout(r, 5));
    await updateExpense(HID, id, { amountPaise: 999, ownerUid: 'bob', source: 'import', createdAt: 0 });
    const d = await rawDoc('households', HID, 'expenses', id);
    assert.equal(d.amountPaise, 999);
    assert.equal(d.ownerUid, 'cy');
    assert.equal(d.source, 'manual');
    assert.equal(d.createdAt, before.createdAt);
    assert.ok(d.updatedAt > before.updatedAt);
  });

  test('another member and the admin cannot edit or delete', async () => {
    as('cy');
    const id = await addExpense(HID, exp({ visibility: 'shared' }), 'cy');
    for (const uid of ['bob', 'admin']) {
      as(uid);
      await assert.rejects(updateExpense(HID, id, { amountPaise: 1 }));
      await assert.rejects(deleteExpense(HID, id));
    }
    assert.equal((await rawDoc('households', HID, 'expenses', id)).amountPaise, 25000);
  });

  test('manual expense is hard-deleted; imported expense keeps a tombstone', async () => {
    as('cy');
    const m = await addExpense(HID, exp(), 'cy');
    await deleteExpense(HID, m);
    assert.equal(await rawDoc('households', HID, 'expenses', m), undefined);
    await raw((db) => setDoc(doc(db, 'households', HID, 'expenses', 'imp1'), {
      ...exp(), ownerUid: 'cy', visibility: 'private', source: 'import', refKey: 'k1', createdAt: 1, updatedAt: 1,
    }));
    await deleteExpense(HID, 'imp1');
    const t = await rawDoc('households', HID, 'expenses', 'imp1');
    assert.equal(t.deleted, true);
    assert.equal(t.refKey, 'k1');
    // tombstones are hidden from listeners
    const rows = await nextRows((cb, err) => listenExpenses(HID, 'mine', 'cy', cb, err));
    assert.deepEqual(rows, []);
  });
});

describe('listenExpenses', () => {
  beforeEach(async () => {
    await raw(async (db) => {
      const base = { type: 'expense', amountPaise: 100, date: '2026-11-01', categoryId: 'c', source: 'manual', createdAt: 1, updatedAt: 1 };
      await setDoc(doc(db, 'households', HID, 'expenses', 'a-priv'), { ...base, ownerUid: 'bob', visibility: 'private' });
      await setDoc(doc(db, 'households', HID, 'expenses', 'a-shared'), { ...base, ownerUid: 'bob', visibility: 'shared' });
      await setDoc(doc(db, 'households', HID, 'expenses', 'c-priv'), { ...base, ownerUid: 'cy', visibility: 'private' });
      await setDoc(doc(db, 'households', HID, 'expenses', 'c-shared'), { ...base, ownerUid: 'cy', visibility: 'shared' });
    });
  });
  const ids = (rows) => rows.map((r) => r.id).sort();

  test("'mine' returns only my rows, with ids", async () => {
    as('bob');
    assert.deepEqual(ids(await nextRows((cb, e) => listenExpenses(HID, 'mine', 'bob', cb, e))), ['a-priv', 'a-shared']);
  });

  test("'shared' returns shared rows of everyone, no private", async () => {
    as('bob');
    assert.deepEqual(ids(await nextRows((cb, e) => listenExpenses(HID, 'shared', 'bob', cb, e))), ['a-shared', 'c-shared']);
  });

  test("'everyone' works for the admin", async () => {
    as('admin');
    assert.equal((await nextRows((cb, e) => listenExpenses(HID, 'everyone', 'admin', cb, e))).length, 4);
  });

  test("'everyone' for a non-admin surfaces a permission error, no throw", async () => {
    as('bob');
    await assert.rejects(nextRows((cb, e) => listenExpenses(HID, 'everyone', 'bob', cb, e)), { code: 'permission-denied' });
  });

  test('returns an unsubscribe function and rejects a bad scope', () => {
    as('bob');
    const unsub = listenExpenses(HID, 'mine', 'bob', () => {}, () => {});
    assert.equal(typeof unsub, 'function');
    unsub();
    assert.throws(() => listenExpenses(HID, 'nope', 'bob', () => {}), /scope/);
  });
});

describe('categories and subcategories', () => {
  test('save, list, archive; never deleted', async () => {
    as('bob');
    const id = await saveCategory(HID, { name: 'Pets', icon: '🐶', color: '#aaa', kind: 'expense' });
    assert.equal((await rawDoc('households', HID, 'categories', id)).archived, false);
    await saveCategory(HID, { id, name: 'Pet care', kind: 'expense', archived: false });
    const d = await rawDoc('households', HID, 'categories', id);
    assert.equal(d.name, 'Pet care');
    assert.equal(d.icon, '🐶'); // merge keeps untouched fields
    assert.ok(!('id' in d));
    await archiveCategory(HID, id);
    assert.equal((await rawDoc('households', HID, 'categories', id)).archived, true);
    const rows = await nextRows((cb, e) => listenCategories(HID, cb, e));
    assert.deepEqual(rows.map((r) => [r.id, r.archived]), [[id, true]]);
  });

  test('subcategories likewise', async () => {
    as('bob');
    const sid = await saveSubcategory(HID, { categoryId: 'c1', name: 'Fuel' });
    assert.equal((await rawDoc('households', HID, 'subcategories', sid)).archived, false);
    await archiveSubcategory(HID, sid);
    const rows = await nextRows((cb, e) => listenSubcategories(HID, cb, e));
    assert.deepEqual(rows.map((r) => [r.id, r.archived, r.categoryId]), [[sid, true, 'c1']]);
  });

  // I5 (final review): the Settings Categories card renames and unarchives.
  test('a member renames and unarchives a category and a subcategory (allowed); a stranger cannot (denied)', async () => {
    as('bob');
    const id = await saveCategory(HID, { name: 'Pets', icon: '🐶', color: '#aaa', kind: 'expense' });
    const sid = await saveSubcategory(HID, { categoryId: id, name: 'Food' });
    await renameCategory(HID, id, '  Pet care ');
    await renameSubcategory(HID, sid, 'Vet');
    await archiveCategory(HID, id);
    await archiveSubcategory(HID, sid);
    await unarchiveCategory(HID, id);
    await unarchiveSubcategory(HID, sid);
    assert.deepEqual(await rawDoc('households', HID, 'categories', id), { name: 'Pet care', icon: '🐶', color: '#aaa', kind: 'expense', archived: false });
    assert.deepEqual(await rawDoc('households', HID, 'subcategories', sid), { categoryId: id, name: 'Vet', archived: false });
    await assert.rejects(renameCategory(HID, id, '   '), /name/i);
    as('stranger');
    await assert.rejects(renameCategory(HID, id, 'Hacked'));
    await assert.rejects(unarchiveSubcategory(HID, sid));
    await assert.rejects(renameSubcategory(HID, sid, 'Hacked'));
    assert.equal((await rawDoc('households', HID, 'categories', id)).name, 'Pet care');
  });

  test('a non-member cannot write categories', async () => {
    as('stranger');
    await assert.rejects(saveCategory(HID, { name: 'X', kind: 'expense' }));
  });
});

describe('seedStarterCategories', () => {
  const expected = () => starterCategories();

  test('seeds all categories and subs once; second call is a no-op', async () => {
    as('admin');
    assert.equal(await seedStarterCategories(HID), true);
    const subTotal = expected().reduce((n, c) => n + c.subs.length, 0);
    assert.equal(await rawCount('households', HID, 'categories'), expected().length);
    assert.equal(await rawCount('households', HID, 'subcategories'), subTotal);
    assert.equal((await rawDoc('households', HID)).categoriesSeeded, true);
    assert.equal((await rawDoc('households', HID)).adminUid, 'admin');
    assert.equal(await seedStarterCategories(HID), false);
    assert.equal(await rawCount('households', HID, 'categories'), expected().length);
  });

  test('concurrent seeding writes one set', async () => {
    as('admin');
    await Promise.all([seedStarterCategories(HID), seedStarterCategories(HID)]);
    assert.equal(await rawCount('households', HID, 'categories'), expected().length);
  });

  test('subcategories point at seeded category ids', async () => {
    as('admin');
    await seedStarterCategories(HID);
    const cats = await raw(async (db) => (await getDocs(collection(db, 'households', HID, 'categories'))).docs.map((d) => d.id));
    const subs = await raw(async (db) => (await getDocs(collection(db, 'households', HID, 'subcategories'))).docs.map((d) => d.data()));
    assert.ok(subs.every((s) => cats.includes(s.categoryId)));
  });
});
