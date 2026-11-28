// Emulator tests for the Task 14 import data layer: commitImport (batched writes, merges,
// summary doc), loadImportKeys (own rows incl. tombstones), saveRule/loadRules, and the rules
// around imported rows (owner-only writes, admin read-only).
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import * as fs from 'firebase/firestore';
import {
  initDb, addExpense, deleteExpense, restoreExpense, loadImportKeys, loadOwnExpenses, importKeysOf, saveRule, loadRules, MAX_RULES,
} from '../../src/db.js';
import { commitImport, ImportCommitError, BATCH_LIMIT } from '../../src/import/commit.js';
import { planImport } from '../../src/import/dedupe.js';
import { buildPreview, finalRows, previewDiffers } from '../../src/import/session.js';

const { doc, getDoc, getDocs, collection, setDoc, updateDoc, setLogLevel } = fs;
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
const rawAll = (...p) => raw(async (db) => (await getDocs(collection(db, ...p))).docs.map((d) => ({ id: d.id, ...d.data() })));

// Statement-like transactions (normalised and verified), oldest first.
const txn = (n, o = {}) => ({
  date: `2026-11-${String((n % 28) + 1).padStart(2, '0')}`,
  details: `UPI/DR/${String(100000000000 + n)}/SHOP ${n}/SBIN/shop${n}@okaxis`,
  type: 'expense',
  amountPaise: 1000 + n,
  balancePaise: null,
  ref: null,
  flags: [],
  ...o,
});
// What the preview hands to commitImport: planImport's refKey plus the chosen category.
const rows = async (txns, existing = []) => {
  const { toAdd, skipped } = await planImport(txns, existing, { order: 'asc' });
  return { skipped, toAdd: toAdd.map((t) => ({ ...t, categoryId: 'c1', merchant: `SHOP ${t.amountPaise}` })) };
};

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
    await setDoc(doc(db, 'households', HID, 'members', 'bob'), { displayName: 'B', defaultVisibility: 'private', role: 'member' });
    await setDoc(doc(db, 'households', HID, 'members', 'cy'), { displayName: 'C', defaultVisibility: 'shared', role: 'member' });
  });
});

describe('commitImport', () => {
  test('3 rows: 3 expense docs plus an imports summary with addedCount 3', async () => {
    as('bob');
    const { toAdd } = await rows([txn(1), txn(2), txn(3)]);
    const { importId } = await commitImport(HID, 'bob', 'nov.pdf', toAdd, new Map(), { rowCount: 3, skippedDuplicates: 0, bank: 'SBI' });
    const docs = await rawAll('households', HID, 'expenses');
    assert.equal(docs.length, 3);
    for (const d of docs) {
      assert.equal(d.ownerUid, 'bob');
      assert.equal(d.source, 'import');
      assert.equal(d.importId, importId);
      assert.match(d.refKey, /^[0-9a-f]{64}$/);
      assert.equal(d.visibility, 'private'); // bob's default
      assert.equal(d.categoryId, 'c1');
      assert.equal(d.type, 'expense');
      assert.ok(!('note' in d) && !('flags' in d) && !('details' in d) && !('balancePaise' in d));
      assert.equal(typeof d.createdAt, 'number');
    }
    assert.deepEqual(new Set(docs.map((d) => d.refKey)), new Set(toAdd.map((t) => t.refKey)));
    const s = await rawDoc('households', HID, 'imports', importId);
    assert.equal(s.ownerUid, 'bob');
    assert.equal(s.fileName, 'nov.pdf');
    assert.equal(s.addedCount, 3);
    assert.equal(s.rowCount, 3);
    assert.equal(s.skippedDuplicates, 0);
    assert.equal(s.mergedCount, 0);
    assert.equal(s.bank, 'SBI');
  });

  test('visibility follows the member default (shared for cy)', async () => {
    as('cy');
    const { toAdd } = await rows([txn(1)]);
    await commitImport(HID, 'cy', 'a.csv', toAdd, new Map());
    const [d] = await rawAll('households', HID, 'expenses');
    assert.equal(d.visibility, 'shared');
  });

  test('importing the same statement again through loadImportKeys + planImport adds 0', async () => {
    as('bob');
    const txns = [txn(1), txn(2), txn(3), txn(3)]; // includes an identical same-day pair
    const first = await rows(txns, await loadImportKeys(HID, 'bob'));
    await commitImport(HID, 'bob', 'nov.pdf', first.toAdd, new Map());
    const second = await rows(txns, await loadImportKeys(HID, 'bob'));
    assert.equal(second.toAdd.length, 0);
    assert.equal(second.skipped, 4);
    assert.equal((await rawAll('households', HID, 'expenses')).length, 4);
  });

  test('the committed preview path (buildPreview -> finalRows -> commitImport) is idempotent', async () => {
    as('bob');
    const rawRows = [
      { date: '01-11-2026', details: 'UPI/DR/111111111111/ZOMATO/SBIN/z@okaxis', debit: '250.00', credit: '', balance: '9,750.00', ref: '', page: 1 },
      { date: '02-11-2026', details: 'SALARY', debit: '', credit: '1,000.00', balance: '10,750.00', ref: '', page: 1 },
    ];
    const categories = [{ id: 'c1', name: 'Other', kind: 'expense' }, { id: 'inc', name: 'Income', kind: 'income' }];
    const run = async () => {
      const model = await buildPreview({ rows: rawRows, headerFound: true, existing: await loadImportKeys(HID, 'bob'), manual: [], rules: [] });
      const edits = new Map(model.rows.map((r) => [r.idx, { categoryId: r.txn.type === 'income' ? 'inc' : 'c1' }]));
      return { model, out: finalRows(model, { edits, categories }) };
    };
    const a = await run();
    assert.equal(a.out.toAdd.length, 2);
    await commitImport(HID, 'bob', 'x.pdf', a.out.toAdd, a.out.merges);
    const b = await run();
    assert.equal(b.model.rows.length, 0);
    assert.equal(b.model.skipped, 2);
    assert.equal(b.out.toAdd.length, 0);
    assert.equal((await rawAll('households', HID, 'expenses')).length, 2);
  });

  test('a merge updates the manual doc (refKey + importId) and creates no new doc', async () => {
    as('bob');
    const manualId = await addExpense(HID, { type: 'expense', amountPaise: 1002, date: '2026-11-03', categoryId: 'food', note: 'lunch', visibility: 'private' }, 'bob');
    const { toAdd } = await rows([txn(1), txn(2)]);
    const { importId } = await commitImport(HID, 'bob', 'nov.pdf', toAdd, new Map([[1, manualId]]));
    const docs = await rawAll('households', HID, 'expenses');
    assert.equal(docs.length, 2); // manual + one imported
    const m = await rawDoc('households', HID, 'expenses', manualId);
    assert.equal(m.refKey, toAdd[1].refKey);
    assert.equal(m.importId, importId);
    assert.equal(m.source, 'manual');
    assert.equal(m.categoryId, 'food'); // keeps its own category and note
    assert.equal(m.note, 'lunch');
    const s = await rawDoc('households', HID, 'imports', importId);
    assert.equal(s.addedCount, 1);
    assert.equal(s.mergedCount, 1);
    // A re-import finds the merged refKey and skips that row too.
    const again = await rows([txn(1), txn(2)], await loadImportKeys(HID, 'bob'));
    assert.equal(again.toAdd.length, 0);
  });

  test('a tombstoned imported row stays skipped on re-import', async () => {
    as('bob');
    const { toAdd } = await rows([txn(1), txn(2)]);
    await commitImport(HID, 'bob', 'nov.pdf', toAdd, new Map());
    const docs = await rawAll('households', HID, 'expenses');
    const victim = docs.find((d) => d.refKey === toAdd[0].refKey);
    await deleteExpense(HID, victim.id, 'import');
    const t = await rawDoc('households', HID, 'expenses', victim.id);
    assert.equal(t.deleted, true);
    assert.equal(t.refKey, toAdd[0].refKey);
    const keys = await loadImportKeys(HID, 'bob');
    assert.deepEqual(keys.find((k) => k.refKey === toAdd[0].refKey), { refKey: toAdd[0].refKey, deleted: true });
    const again = await rows([txn(1), txn(2)], keys);
    assert.equal(again.toAdd.length, 0);
  });

  test('~1000 rows commit in several batches of at most 450 writes', async () => {
    as('bob');
    const many = Array.from({ length: 1000 }, (_, n) => txn(n, { amountPaise: 1000 + n }));
    const { toAdd } = await rows(many);
    assert.equal(toAdd.length, 1000);
    const batches = [];
    const { importId } = await commitImport(HID, 'bob', 'big.csv', toAdd, new Map(), {}, { onBatch: (n) => batches.push(n) });
    assert.ok(BATCH_LIMIT <= 450);
    assert.deepEqual(batches, [450, 450, 100, 1]); // three expense batches, then the summary last
    const docs = await rawAll('households', HID, 'expenses');
    assert.equal(docs.length, 1000);
    assert.ok(docs.every((d) => d.importId === importId && /^[0-9a-f]{64}$/.test(d.refKey)));
    assert.equal((await rawDoc('households', HID, 'imports', importId)).addedCount, 1000);
  });

  test('a failure part-way reports how many rows were saved; a re-import completes the rest', async () => {
    as('cy');
    const cyShared = await addExpense(HID, { type: 'expense', amountPaise: 99, date: '2026-11-01', categoryId: 'c1', visibility: 'shared' }, 'cy');
    as('bob');
    const many = Array.from({ length: 500 }, (_, n) => txn(n, { amountPaise: 2000 + n }));
    const { toAdd } = await rows(many);
    // Row 460 points at a merge target bob can read (cy's shared entry) but not write: the
    // pre-check passes, and its batch (the second) fails.
    const err = await commitImport(HID, 'bob', 'f.csv', toAdd, new Map([[460, cyShared]])).catch((e) => e);
    assert.ok(err instanceof ImportCommitError, String(err));
    assert.equal(err.saved, 450);
    assert.equal(err.total, 500);
    assert.match(err.message, /450 of 500/);
    assert.equal((await rawAll('households', HID, 'imports')).length, 0); // summary is written last
    const bobs = async () => (await rawAll('households', HID, 'expenses')).filter((d) => d.ownerUid === 'bob');
    const saved = await bobs();
    assert.equal(saved.length, 450);
    assert.ok(saved.every((d) => d.importId && d.refKey));
    assert.ok(!('refKey' in (await rawDoc('households', HID, 'expenses', cyShared))));
    const rest = await rows(many, await loadImportKeys(HID, 'bob'));
    assert.equal(rest.toAdd.length, 50);
    await commitImport(HID, 'bob', 'f.csv', rest.toAdd, new Map());
    assert.equal((await bobs()).length, 500);
  });

  test('rejects malformed rows before writing anything', async () => {
    as('bob');
    const { toAdd } = await rows([txn(1), txn(2)]);
    for (const bad of [{ refKey: undefined }, { amountPaise: 0 }, { date: '01-11-2026' }, { categoryId: '' }, { type: 'gift' }]) {
      await assert.rejects(commitImport(HID, 'bob', 'x', [toAdd[0], { ...toAdd[1], ...bad }], new Map()), /row 2/);
    }
    assert.equal((await rawAll('households', HID, 'expenses')).length, 0);
  });

  test('a merge into someone else\'s expense is denied (the admin cannot write a member row)', async () => {
    as('bob');
    const bobId = await addExpense(HID, { type: 'expense', amountPaise: 1001, date: '2026-11-02', categoryId: 'c1', visibility: 'private' }, 'bob');
    as('admin');
    const { toAdd } = await rows([txn(1)]);
    const err = await commitImport(HID, 'admin', 'x', toAdd, new Map([[0, bobId]])).catch((e) => e);
    assert.ok(err instanceof ImportCommitError);
    assert.equal(err.saved, 0);
    assert.ok(!('refKey' in (await rawDoc('households', HID, 'expenses', bobId))));
  });
});

describe('review fixes', () => {
  const manualExp = { type: 'expense', amountPaise: 1002, date: '2026-11-03', categoryId: 'food', note: 'lunch', visibility: 'private' };

  test('deleting a merged manual row keeps a tombstone; re-import adds 0; undo restores it', async () => {
    as('bob');
    const manualId = await addExpense(HID, manualExp, 'bob');
    const { toAdd } = await rows([txn(1), txn(2)]);
    await commitImport(HID, 'bob', 'nov.pdf', toAdd, new Map([[1, manualId]]));
    const row = { id: manualId, ...(await rawDoc('households', HID, 'expenses', manualId)) };
    assert.equal(row.source, 'manual');
    await deleteExpense(HID, manualId, row); // as the Recent list does (passes the row)
    const t = await rawDoc('households', HID, 'expenses', manualId);
    assert.equal(t.deleted, true);
    assert.equal(t.refKey, toAdd[1].refKey);
    const again = await rows([txn(1), txn(2)], await loadImportKeys(HID, 'bob'));
    assert.equal(again.toAdd.length, 0);
    await restoreExpense(HID, row);
    const back = await rawDoc('households', HID, 'expenses', manualId);
    assert.ok(!('deleted' in back));
    assert.equal(back.note, 'lunch');
  });

  test('deleteExpense without a hint reads the doc and tombstones a merged row too', async () => {
    as('bob');
    const manualId = await addExpense(HID, manualExp, 'bob');
    const { toAdd } = await rows([txn(2)]);
    await commitImport(HID, 'bob', 'nov.pdf', toAdd, new Map([[0, manualId]]));
    await deleteExpense(HID, manualId);
    assert.equal((await rawDoc('households', HID, 'expenses', manualId)).deleted, true);
    // A plain manual row is still hard-deleted.
    const plain = await addExpense(HID, { ...manualExp, amountPaise: 777 }, 'bob');
    await deleteExpense(HID, plain);
    assert.equal(await rawDoc('households', HID, 'expenses', plain), undefined);
  });

  test('commitImport refuses to merge into a manual entry that is already linked to an import', async () => {
    as('bob');
    const manualId = await addExpense(HID, manualExp, 'bob');
    const first = await rows([txn(2)]);
    await commitImport(HID, 'bob', 'a.pdf', first.toAdd, new Map([[0, manualId]]));
    const second = await rows([txn(2, { ref: 'OTHER1' })]);
    await assert.rejects(commitImport(HID, 'bob', 'b.csv', second.toAdd, new Map([[0, manualId]])), /already linked/);
    assert.equal((await rawDoc('households', HID, 'expenses', manualId)).refKey, first.toAdd[0].refKey);
    assert.equal((await rawAll('households', HID, 'expenses')).length, 1);
    assert.equal((await rawAll('households', HID, 'imports')).length, 1);
  });

  test('stale preview: refreshing before the second commit finds the change and adds nothing', async () => {
    as('bob');
    const rawRows = [
      { date: '01-11-2026', details: 'UPI/DR/111111111111/ZOMATO/SBIN/z@okaxis', debit: '250.00', credit: '', balance: '9,750.00', ref: '', page: 1 },
      { date: '02-11-2026', details: 'SALARY', debit: '', credit: '1,000.00', balance: '10,750.00', ref: '', page: 1 },
    ];
    const categories = [{ id: 'c1', name: 'Other', kind: 'expense' }, { id: 'inc', name: 'Income', kind: 'income' }];
    const preview = async () => {
      const own = await loadOwnExpenses(HID, 'bob');
      const model = await buildPreview({
        rows: rawRows, headerFound: true, existing: importKeysOf(own),
        manual: own.filter((r) => r.source === 'manual' && !r.deleted), imported: own.filter((r) => r.refKey),
      });
      const edits = new Map(model.rows.map((r) => [r.idx, { categoryId: r.txn.type === 'income' ? 'inc' : 'c1' }]));
      return { model, out: finalRows(model, { edits, categories }) };
    };
    const a = await preview(); // tab 1
    const b = await preview(); // tab 2, opened at the same time
    assert.equal(previewDiffers(a, b), false);
    await commitImport(HID, 'bob', 'x.pdf', a.out.toAdd, a.out.merges);
    // Tab 2 taps Import: the view refreshes first and compares.
    const fresh = await preview();
    assert.equal(previewDiffers(b, fresh), true);
    assert.equal(fresh.out.toAdd.length, 0);
    assert.equal((await rawAll('households', HID, 'expenses')).length, 2);
  });
});

describe('rules for imported rows', () => {
  let bobRow;
  beforeEach(async () => {
    as('bob');
    const { toAdd } = await rows([txn(1)]);
    await commitImport(HID, 'bob', 'nov.pdf', toAdd, new Map());
    [bobRow] = await rawAll('households', HID, 'expenses');
  });

  test('the admin can read but cannot update, tombstone or delete a member\'s imported row', async () => {
    const db = as('admin');
    const ref = doc(db, 'households', HID, 'expenses', bobRow.id);
    await assertSucceeds(getDoc(ref));
    await assertFails(updateDoc(ref, { categoryId: 'c2' }));
    await assertFails(updateDoc(ref, { deleted: true }));
    await assertFails(updateDoc(ref, { refKey: 'x' }));
    await assertFails(fs.deleteDoc(ref));
  });

  test('another member cannot read or write it; unauthenticated users neither', async () => {
    const db = as('cy');
    const ref = doc(db, 'households', HID, 'expenses', bobRow.id);
    await assertFails(getDoc(ref));
    await assertFails(updateDoc(ref, { deleted: true }));
    const anon = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'households', HID, 'expenses', bobRow.id)));
    await assertFails(updateDoc(doc(anon, 'households', HID, 'expenses', bobRow.id), { deleted: true }));
    await assertFails(setDoc(doc(anon, 'households', HID, 'expenses', 'new'), { ...bobRow, ownerUid: 'anon' }));
  });

  test('nobody can commit an import as someone else', async () => {
    as('cy');
    const { toAdd } = await rows([txn(5)]);
    const err = await commitImport(HID, 'bob', 'x', toAdd, new Map()).catch((e) => e);
    assert.ok(err instanceof ImportCommitError);
    assert.equal(err.saved, 0);
  });

  test('imports summaries: owner and admin read; another member cannot', async () => {
    const [s] = await rawAll('households', HID, 'imports');
    await assertSucceeds(getDoc(doc(as('bob'), 'households', HID, 'imports', s.id)));
    await assertSucceeds(getDoc(doc(as('admin'), 'households', HID, 'imports', s.id)));
    await assertFails(getDoc(doc(as('cy'), 'households', HID, 'imports', s.id)));
    await assertFails(updateDoc(doc(as('admin'), 'households', HID, 'imports', s.id), { addedCount: 0 }));
  });
});

describe('loadImportKeys / loadOwnExpenses', () => {
  test('returns the caller\'s own refKeys, tombstones included, never other members\' rows', async () => {
    as('cy');
    const cyRows = await rows([txn(9)]);
    await commitImport(HID, 'cy', 'c.pdf', cyRows.toAdd, new Map());
    as('bob');
    await addExpense(HID, { type: 'expense', amountPaise: 500, date: '2026-11-01', categoryId: 'c1', visibility: 'shared' }, 'bob');
    const { toAdd } = await rows([txn(1), txn(2)]);
    await commitImport(HID, 'bob', 'b.pdf', toAdd, new Map());
    const victim = (await rawAll('households', HID, 'expenses')).find((d) => d.refKey === toAdd[1].refKey);
    await deleteExpense(HID, victim.id, 'import');
    const keys = await loadImportKeys(HID, 'bob');
    assert.equal(keys.length, 2);
    assert.deepEqual(keys.map((k) => k.refKey).sort(), toAdd.map((t) => t.refKey).sort());
    assert.equal(keys.filter((k) => k.deleted).length, 1);
    assert.ok(!keys.some((k) => k.refKey === cyRows.toAdd[0].refKey));
    const own = await loadOwnExpenses(HID, 'bob');
    assert.equal(own.length, 3); // manual + 2 imported (one tombstoned)
    assert.ok(own.every((r) => r.ownerUid === 'bob' && typeof r.id === 'string'));
  });
});

describe('saveRule / loadRules', () => {
  test('loadRules is [] when the member has no rules', async () => {
    as('bob');
    assert.deepEqual(await loadRules(HID, 'bob'), []);
  });

  test('appends, dedupes on match case-insensitively (latest wins), keeps the members schema', async () => {
    as('bob');
    await saveRule(HID, 'bob', { match: 'swiggy', categoryId: 'food', subcategoryId: 's1' });
    await saveRule(HID, 'bob', { match: 'CRED', categoryId: 'tr', type: 'transfer' });
    await saveRule(HID, 'bob', { match: ' Swiggy ', categoryId: 'food2' });
    const rules = await loadRules(HID, 'bob');
    // Newest first: applyRules takes the first match, so the latest decision wins.
    assert.deepEqual(rules, [
      { match: 'Swiggy', categoryId: 'food2' },
      { match: 'CRED', categoryId: 'tr', type: 'transfer' },
    ]);
    const m = await rawDoc('households', HID, 'members', 'bob');
    assert.deepEqual(Object.keys(m).sort(), ['defaultVisibility', 'displayName', 'role', 'rules']);
  });

  test('rejects invalid rules and caps the list size', async () => {
    as('bob');
    await assert.rejects(saveRule(HID, 'bob', { match: '  ', categoryId: 'c' }));
    await assert.rejects(saveRule(HID, 'bob', { match: 'x', categoryId: '' }));
    await assert.rejects(saveRule(HID, 'bob', { match: 'x', categoryId: 'c', type: 'gift' }));
    await raw(async (db) => updateDoc(doc(db, 'households', HID, 'members', 'bob'), {
      rules: Array.from({ length: MAX_RULES }, (_, n) => ({ match: `m${n}`, categoryId: 'c' })),
    }));
    await assert.rejects(saveRule(HID, 'bob', { match: 'one-more', categoryId: 'c' }), /rules/);
    await saveRule(HID, 'bob', { match: 'M3', categoryId: 'c9' }); // replacing one still works
    const rules = await loadRules(HID, 'bob');
    assert.equal(rules.length, MAX_RULES);
    assert.deepEqual(rules[0], { match: 'M3', categoryId: 'c9' });
    assert.equal(rules.filter((r) => r.match.toLowerCase() === 'm3').length, 1);
  });

  test('loadRules drops malformed stored entries', async () => {
    await raw(async (db) => updateDoc(doc(db, 'households', HID, 'members', 'bob'), {
      rules: [{ match: 'ok', categoryId: 'c' }, { match: 5 }, null, 'x', { match: 'y' }],
    }));
    as('bob');
    assert.deepEqual(await loadRules(HID, 'bob'), [{ match: 'ok', categoryId: 'c' }]);
  });

  test('another member cannot read or write my rules', async () => {
    const db = as('cy');
    await assertFails(updateDoc(doc(db, 'households', HID, 'members', 'bob'), { rules: [] }));
    await assert.rejects(saveRule(HID, 'bob', { match: 'x', categoryId: 'c' }));
  });
});
