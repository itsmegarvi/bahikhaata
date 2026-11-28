import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expenseFormToInput, expenseToFormValues } from '../src/expense-form.js';

const form = (o = {}) => ({
  amount: '250', categoryId: 'food', categoryKind: 'expense', subcategoryId: 'zomato',
  date: '2026-11-28', note: '', merchant: '', shared: false, ...o,
});

test('common path: rupees become integer paise, private, expense', () => {
  const r = expenseFormToInput(form());
  assert.deepEqual(r, {
    ok: true,
    input: { type: 'expense', amountPaise: 25000, date: '2026-11-28', categoryId: 'food', subcategoryId: 'zomato', visibility: 'private' },
  });
});

test('decimals, grouping and the rupee sign', () => {
  assert.equal(expenseFormToInput(form({ amount: '99.5' })).input.amountPaise, 9950);
  assert.equal(expenseFormToInput(form({ amount: ' 1,234.56 ' })).input.amountPaise, 123456);
  assert.equal(expenseFormToInput(form({ amount: '₹40' })).input.amountPaise, 4000);
  assert.ok(Number.isInteger(expenseFormToInput(form({ amount: '0.07' })).input.amountPaise));
});

test('rejects empty, zero, unparseable and absurd amounts with a message', () => {
  for (const amount of ['', '   ', '0', '0.00', 'abc', '12.345', '-5', '250 dr', '1e3', '99999999999']) {
    const r = expenseFormToInput(form({ amount }));
    assert.equal(r.ok, false, amount);
    assert.equal(typeof r.errors.amount, 'string', amount);
  }
  assert.match(expenseFormToInput(form({ amount: '' })).errors.amount, /enter an amount/i);
  assert.match(expenseFormToInput(form({ amount: '0' })).errors.amount, /more than zero/i);
});

test('needs a category and a real date', () => {
  assert.ok(expenseFormToInput(form({ categoryId: null })).errors.category);
  assert.ok(expenseFormToInput(form({ date: '' })).errors.date);
  assert.ok(expenseFormToInput(form({ date: '2026-02-30' })).errors.date);
  const both = expenseFormToInput(form({ amount: '', categoryId: '' }));
  assert.ok(both.errors.amount && both.errors.category);
});

test('type follows the category kind; shared toggle sets visibility', () => {
  assert.equal(expenseFormToInput(form({ categoryKind: 'income' })).input.type, 'income');
  assert.equal(expenseFormToInput(form({ categoryKind: 'transfer' })).input.type, 'transfer');
  assert.equal(expenseFormToInput(form({ categoryKind: undefined })).input.type, 'expense');
  assert.equal(expenseFormToInput(form({ shared: true })).input.visibility, 'shared');
});

test('note and merchant are trimmed; blanks are omitted on add', () => {
  const r = expenseFormToInput(form({ note: '  dinner ', merchant: ' Zomato ', subcategoryId: null }));
  assert.equal(r.input.note, 'dinner');
  assert.equal(r.input.merchant, 'Zomato');
  assert.ok(!('subcategoryId' in r.input));
  const blank = expenseFormToInput(form({ note: '   ' }));
  assert.ok(!('note' in blank.input) && !('merchant' in blank.input));
});

test('forUpdate: blanks become null so the field is cleared', () => {
  const r = expenseFormToInput(form({ note: ' ', merchant: '', subcategoryId: null }), { forUpdate: true });
  assert.equal(r.input.note, null);
  assert.equal(r.input.merchant, null);
  assert.equal(r.input.subcategoryId, null);
});

test('expenseToFormValues round-trips a stored row', () => {
  const row = { type: 'expense', amountPaise: 9950, date: '2026-11-01', categoryId: 'food', subcategoryId: 'z', note: 'n', visibility: 'shared' };
  const v = expenseToFormValues(row);
  assert.deepEqual(v, { amount: '99.50', categoryId: 'food', subcategoryId: 'z', date: '2026-11-01', note: 'n', merchant: '', shared: true });
  assert.equal(expenseToFormValues({ ...row, amountPaise: 25000 }).amount, '250');
  assert.equal(expenseToFormValues({ ...row, amountPaise: 7 }).amount, '0.07');
  assert.equal(expenseFormToInput({ ...v, categoryKind: 'expense' }).input.amountPaise, 9950);
});
