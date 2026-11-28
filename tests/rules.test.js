import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyRules } from '../src/import/rules.js';

const txn = (details, o = {}) => ({
  date: '2025-02-01',
  details,
  type: 'expense',
  amountPaise: 25000,
  balancePaise: null,
  ref: null,
  flags: [],
  ...o,
});

const SWIGGY = 'UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici';

test('a matching rule categorises the row (case-insensitive)', () => {
  const out = applyRules(txn(SWIGGY), [{ match: 'swiggy', categoryId: 'food', subcategoryId: 'swiggy' }]);
  assert.equal(out.categoryId, 'food');
  assert.equal(out.subcategoryId, 'swiggy');
  assert.equal(out.type, 'expense');
});

test('a transfer rule sets the type', () => {
  const out = applyRules(txn('CARD PAYMENT 4111 XXXX'), [
    { match: 'CARD PAYMENT', categoryId: 'transfer', type: 'transfer' },
  ]);
  assert.equal(out.type, 'transfer');
  assert.equal(out.categoryId, 'transfer');
  assert.equal('subcategoryId' in out, false);
});

test('a non-transfer rule type leaves the txn type alone', () => {
  const out = applyRules(txn('REFUND SWIGGY', { type: 'income' }), [
    { match: 'swiggy', categoryId: 'food', type: 'expense' },
  ]);
  assert.equal(out.type, 'income');
});

test('first matching rule wins', () => {
  const out = applyRules(txn(SWIGGY), [
    { match: 'zomato', categoryId: 'nope' },
    { match: 'SWIG', categoryId: 'first' },
    { match: 'swiggy', categoryId: 'second' },
  ]);
  assert.equal(out.categoryId, 'first');
});

test('rules also match the extracted vpa', () => {
  const out = applyRules(txn(SWIGGY), [{ match: '@icici', categoryId: 'bank' }]);
  assert.equal(out.categoryId, 'bank');
});

test('empty, whitespace-only or non-string match never matches', () => {
  const out = applyRules(txn(SWIGGY), [
    { match: '', categoryId: 'empty' },
    { match: '   ', categoryId: 'blank' },
    { match: undefined, categoryId: 'missing' },
    { match: 'swiggy', categoryId: 'food' },
  ]);
  assert.equal(out.categoryId, 'food');
  const none = applyRules(txn(SWIGGY), [{ match: ' ', categoryId: 'blank', type: 'transfer' }]);
  assert.equal(none.categoryId, undefined);
  assert.equal(none.type, 'expense');
});

test('no match returns an uncategorised copy', () => {
  const t = txn('CASH DEPOSIT', { type: 'income' });
  const out = applyRules(t, [{ match: 'swiggy', categoryId: 'food' }]);
  assert.notEqual(out, t);
  assert.deepEqual(out, t);
  assert.equal('categoryId' in out, false);
});

test('empty or missing rules list', () => {
  assert.deepEqual(applyRules(txn(SWIGGY), []), txn(SWIGGY));
  assert.deepEqual(applyRules(txn(SWIGGY), undefined), txn(SWIGGY));
});

test('input txn and rules are not mutated', () => {
  const t = txn(SWIGGY, { flags: ['balance-mismatch'] });
  const rules = [{ match: 'swiggy', categoryId: 'food', type: 'transfer' }];
  const snapT = structuredClone(t);
  const snapR = structuredClone(rules);
  const out = applyRules(t, rules);
  assert.deepEqual(t, snapT);
  assert.deepEqual(rules, snapR);
  assert.notEqual(out.flags, t.flags);
  assert.deepEqual(out.flags, ['balance-mismatch']);
});

test('a transfer rule records the parser-derived type as originalType', () => {
  const out = applyRules(txn('CARD PAYMENT 4111'), [{ match: 'card payment', categoryId: 't', type: 'transfer' }]);
  assert.equal(out.type, 'transfer');
  assert.equal(out.originalType, 'expense');
});

test('applying rules twice keeps the first originalType', () => {
  const rule = [{ match: 'card payment', categoryId: 't', type: 'transfer' }];
  const once = applyRules(txn('CARD PAYMENT 4111', { type: 'income' }), rule);
  const twice = applyRules(once, rule);
  assert.equal(twice.type, 'transfer');
  assert.equal(twice.originalType, 'income');
  assert.equal(once.originalType, 'income');
});
