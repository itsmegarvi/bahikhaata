import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMergeCandidates } from '../src/import/match.js';

const imp = (date, amountPaise, o = {}) => ({
  date,
  details: 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl',
  type: 'expense',
  amountPaise,
  balancePaise: null,
  ref: null,
  flags: [],
  refKey: `k-${date}-${amountPaise}`,
  ...o,
});

const man = (id, date, amountPaise, o = {}) => ({
  id,
  type: 'expense',
  amountPaise,
  date,
  categoryId: 'food',
  visibility: 'shared',
  source: 'manual',
  ownerUid: 'u1',
  createdAt: 1000,
  updatedAt: 1000,
  ...o,
});

test('manual Rs 250 on 02-01 matches an import 3 days later, not 4', () => {
  const m = man('m1', '2025-02-01', 25000);
  const hit = findMergeCandidates([imp('2025-02-04', 25000)], [m]);
  assert.equal(hit.size, 1);
  assert.equal(hit.get(0), m);
  assert.equal(findMergeCandidates([imp('2025-02-05', 25000)], [m]).size, 0);
});

test('the window is symmetric: import before the manual entry', () => {
  const m = man('m1', '2025-02-04', 25000);
  assert.equal(findMergeCandidates([imp('2025-02-01', 25000)], [m]).size, 1);
  assert.equal(findMergeCandidates([imp('2025-01-31', 25000)], [m]).size, 0);
});

test('the window crosses month and year boundaries', () => {
  assert.equal(findMergeCandidates([imp('2025-01-02', 100)], [man('m', '2024-12-30', 100)]).size, 1);
  assert.equal(findMergeCandidates([imp('2025-03-02', 100)], [man('m', '2025-02-27', 100)]).size, 1);
  assert.equal(findMergeCandidates([imp('2025-03-03', 100)], [man('m', '2025-02-27', 100)]).size, 0);
});

test('amount and type must match', () => {
  assert.equal(findMergeCandidates([imp('2025-02-01', 25001)], [man('m', '2025-02-01', 25000)]).size, 0);
  assert.equal(
    findMergeCandidates([imp('2025-02-01', 25000, { type: 'income' })], [man('m', '2025-02-01', 25000)]).size,
    0,
  );
});

test('one manual entry is never matched to two txns', () => {
  const m = man('m1', '2025-02-01', 25000);
  const res = findMergeCandidates([imp('2025-02-02', 25000, { refKey: 'a' }), imp('2025-02-03', 25000, { refKey: 'b' })], [m]);
  assert.equal(res.size, 1);
  assert.equal(res.get(0), m); // the closer txn wins
});

test('one txn gets at most one manual entry; closest date wins, then earliest createdAt', () => {
  const far = man('far', '2025-02-01', 25000, { createdAt: 1 });
  const nearLate = man('nearLate', '2025-02-03', 25000, { createdAt: 900 });
  const nearEarly = man('nearEarly', '2025-02-05', 25000, { createdAt: 100 });
  const res = findMergeCandidates([imp('2025-02-04', 25000)], [far, nearLate, nearEarly]);
  assert.equal(res.size, 1);
  assert.equal(res.get(0).id, 'nearEarly');
});

test('several txns and several manuals pair one-to-one', () => {
  const m1 = man('m1', '2025-02-01', 25000);
  const m2 = man('m2', '2025-02-03', 25000);
  const txns = [imp('2025-02-01', 25000, { refKey: 'a' }), imp('2025-02-03', 25000, { refKey: 'b' }), imp('2025-02-02', 25000, { refKey: 'c' })];
  const res = findMergeCandidates(txns, [m2, m1]);
  assert.equal(res.size, 2);
  assert.equal(res.get(0).id, 'm1');
  assert.equal(res.get(1).id, 'm2');
  assert.equal(res.has(2), false);
  assert.equal(new Set([...res.values()].map((e) => e.id)).size, 2);
});

test('deleted, imported, linked and non-manual rows are excluded', () => {
  const t = [imp('2025-02-01', 25000)];
  assert.equal(findMergeCandidates(t, [man('d', '2025-02-01', 25000, { deleted: true })]).size, 0);
  assert.equal(findMergeCandidates(t, [man('i', '2025-02-01', 25000, { source: 'import' })]).size, 0);
  assert.equal(findMergeCandidates(t, [man('r', '2025-02-01', 25000, { refKey: 'x' })]).size, 0);
  assert.equal(findMergeCandidates(t, [man('ok', '2025-02-01', 25000, { deleted: false, refKey: '' })]).size, 1);
});

test('empty inputs give an empty map', () => {
  assert.equal(findMergeCandidates([], []).size, 0);
  assert.equal(findMergeCandidates([imp('2025-02-01', 1)], []).size, 0);
  assert.equal(findMergeCandidates([], [man('m', '2025-02-01', 1)]).size, 0);
});

test('inputs are not mutated', () => {
  const txns = [imp('2025-02-01', 25000), imp('2025-02-02', 25000, { refKey: 'z' })];
  const manual = [man('b', '2025-02-02', 25000, { createdAt: 5 }), man('a', '2025-02-01', 25000, { createdAt: 9 })];
  const sT = structuredClone(txns);
  const sM = structuredClone(manual);
  findMergeCandidates(txns, manual);
  assert.deepEqual(txns, sT);
  assert.deepEqual(manual, sM);
});

test('rule re-typed rows: match on the statement direction, or on the current type', () => {
  const retyped = [imp('2025-02-01', 25000, { type: 'transfer', originalType: 'expense' })];
  assert.equal(findMergeCandidates(retyped, [man('e', '2025-02-01', 25000)]).size, 1);
  assert.equal(findMergeCandidates(retyped, [man('t', '2025-02-01', 25000, { type: 'transfer' })]).size, 1);
  assert.equal(findMergeCandidates(retyped, [man('i', '2025-02-01', 25000, { type: 'income' })]).size, 0);
});

// Task 14 review: the preview ticks a merge offer only when it is unambiguous.
import { findMergeOffers } from '../src/import/match.js';

test('findMergeOffers: unique only when one row and one manual entry pair up', () => {
  const t = (date, amountPaise = 25000) => ({ date, details: 'X', type: 'expense', amountPaise, balancePaise: null, ref: null, flags: [], refKey: date });
  const m = (id, date, amountPaise = 25000) => ({ id, source: 'manual', type: 'expense', amountPaise, date, categoryId: 'c', createdAt: 1 });
  const one = findMergeOffers([t('2026-11-01')], [m('a', '2026-11-02')]);
  assert.deepEqual([...one].map(([i, o]) => [i, o.expense.id, o.unique]), [[0, 'a', true]]);
  // Two rows compete for one manual entry: the pairing exists, but it is not unique.
  const rows2 = findMergeOffers([t('2026-11-01'), t('2026-11-02')], [m('a', '2026-11-02')]);
  assert.deepEqual([...rows2].map(([i, o]) => [i, o.expense.id, o.unique]), [[1, 'a', false]]);
  // Two manual entries compete for one row.
  const man2 = findMergeOffers([t('2026-11-01')], [m('a', '2026-11-01'), m('b', '2026-11-03')]);
  assert.deepEqual([...man2].map(([i, o]) => [i, o.expense.id, o.unique]), [[0, 'a', false]]);
  // Out-of-window or other-amount entries do not count as competitors.
  const far = findMergeOffers([t('2026-11-01')], [m('a', '2026-11-01'), m('b', '2026-11-09'), m('c', '2026-11-01', 999)]);
  assert.equal(far.get(0).unique, true);
  // The original Map<index, Expense> API is unchanged.
  assert.equal(findMergeCandidates([t('2026-11-01')], [m('a', '2026-11-02')]).get(0).id, 'a');
});
