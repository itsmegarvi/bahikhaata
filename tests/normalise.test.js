import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseRows } from '../src/import/normalise.js';

const row = (o = {}) => ({
  date: '1 Feb 2025', details: 'UPI/x', debit: '', credit: '', balance: '', ref: '', page: 1, ...o,
});
const one = (o) => normaliseRows([row(o)])[0];

test('debit row becomes an expense with full Txn shape', () => {
  assert.deepEqual(
    one({ debit: '1,250.00', balance: '1,23,456.78 CR', ref: ' R1 ' }),
    { date: '2025-02-01', details: 'UPI/x', type: 'expense', amountPaise: 125000,
      balancePaise: 12345678, ref: 'R1', flags: [] },
  );
});

test('credit row becomes income', () => {
  assert.deepEqual(
    one({ credit: '50,000.00' }),
    { date: '2025-02-01', details: 'UPI/x', type: 'income', amountPaise: 5000000,
      balancePaise: null, ref: null, flags: [] },
  );
});

test('ungrouped, Indian and western grouping are valid', () => {
  assert.equal(one({ debit: '250' }).amountPaise, 25000);
  assert.equal(one({ debit: '250.5' }).amountPaise, 25050);
  assert.deepEqual(one({ debit: '1,23,456.78' }).flags, []);
  assert.equal(one({ debit: '1,23,456.78' }).amountPaise, 12345678);
  assert.deepEqual(one({ debit: '123,456.78' }).flags, []);
  assert.equal(one({ debit: '10,00,000.00' }).amountPaise, 100000000);
});

test('bad dates are flagged and keep raw text', () => {
  const t = one({ date: ' 32/13/2025 ', debit: '1' });
  assert.equal(t.date, '32/13/2025');
  assert.deepEqual(t.flags, ['bad-date']);
});

test('date formats: slashes, dashes, iso, dots, first of two dates', () => {
  assert.equal(one({ date: '01-11-2026', debit: '1' }).date, '2026-11-01');
  assert.equal(one({ date: '2026-11-01', debit: '1' }).date, '2026-11-01');
  assert.equal(one({ date: '01.11.2026', debit: '1' }).date, '2026-11-01');
  assert.equal(one({ date: '01/11/26 03/11/26', debit: '1' }).date, '2026-11-01');
  assert.equal(one({ date: '1 Feb 2025 3 Feb 2025', debit: '1' }).date, '2025-02-01');
});

test('Excel serial dates', () => {
  assert.equal(one({ date: '45678', debit: '1' }).date, '2025-01-21');
  assert.equal(one({ date: '45678.0', debit: '1' }).date, '2025-01-21');
  assert.equal(one({ date: '45678.75', debit: '1' }).date, '2025-01-21');
  assert.equal(one({ date: '32874', debit: '1' }).date, '1990-01-01');
  assert.equal(one({ date: '73415', debit: '1' }).date, '2100-12-31');
});

test('Excel serial out of range is bad-date', () => {
  for (const d of ['32873', '73416', '1', '20250101']) {
    const t = one({ date: d, debit: '1' });
    assert.equal(t.date, d);
    assert.deepEqual(t.flags, ['bad-date']);
  }
});

test('no-amount', () => {
  assert.deepEqual(
    one({}),
    { date: '2025-02-01', details: 'UPI/x', type: 'expense', amountPaise: 0,
      balancePaise: null, ref: null, flags: ['no-amount'] },
  );
});

test('both-amounts uses the larger; tie goes to debit', () => {
  const a = one({ debit: '100.00', credit: '300.00' });
  assert.deepEqual([a.type, a.amountPaise, a.flags], ['income', 30000, ['both-amounts']]);
  const b = one({ debit: '500.00', credit: '300.00' });
  assert.deepEqual([b.type, b.amountPaise, b.flags], ['expense', 50000, ['both-amounts']]);
  const c = one({ debit: '100.00', credit: '100.00' });
  assert.deepEqual([c.type, c.amountPaise, c.flags], ['expense', 10000, ['both-amounts']]);
});

test('zero amount', () => {
  const t = one({ debit: '0.00' });
  assert.deepEqual([t.type, t.amountPaise, t.flags], ['expense', 0, ['zero-amount']]);
  const u = one({ credit: '0' });
  assert.deepEqual([u.type, u.amountPaise, u.flags], ['income', 0, ['zero-amount']]);
  const v = one({ debit: '0.00', credit: '40.00' });
  assert.deepEqual([v.type, v.amountPaise, v.flags], ['income', 4000, []]);
});

test('negative, bracketed and odd-grouped amounts are bad-amount', () => {
  for (const d of ['-250.00', '(250.00)', '1,2,3', '12,34', '1,234,56.00', ',250', 'abc']) {
    const t = one({ debit: d });
    assert.equal(t.amountPaise, 0, d);
    assert.equal(t.type, 'expense', d);
    assert.deepEqual(t.flags, ['bad-amount'], d);
  }
  const c = one({ credit: '(5.00)' });
  assert.deepEqual([c.type, c.amountPaise, c.flags], ['income', 0, ['bad-amount']]);
});

test('bad debit with valid credit keeps the credit', () => {
  const t = one({ debit: '-1.00', credit: '70.00' });
  assert.deepEqual([t.type, t.amountPaise, t.flags], ['income', 7000, ['bad-amount']]);
});

test('balance CR, DR, none, bad', () => {
  assert.equal(one({ debit: '1', balance: '1,00,000.50 CR' }).balancePaise, 10000050);
  assert.equal(one({ debit: '1', balance: '2,500.00 DR' }).balancePaise, -250000);
  assert.equal(one({ debit: '1', balance: '2,500.00' }).balancePaise, 250000);
  assert.equal(one({ debit: '1', balance: '' }).balancePaise, null);
  const bad = one({ debit: '1', balance: '-5.00' });
  assert.equal(bad.balancePaise, null);
  assert.deepEqual(bad.flags, ['bad-balance']);
  assert.deepEqual(one({ debit: '1', balance: '1,2,3 CR' }).flags, ['bad-balance']);
});

test('details whitespace collapsed; empty and whitespace ref null', () => {
  assert.equal(one({ debit: '1', details: '  a \t b\n  c ' }).details, 'a b c');
  assert.equal(one({ debit: '1', ref: '   ' }).ref, null);
});

test('flags accumulate, order of rows preserved, nothing dropped', () => {
  const out = normaliseRows([row({ date: 'zz' }), row({ debit: '5' }), row({ date: 'q', balance: 'x' })]);
  assert.equal(out.length, 3);
  assert.deepEqual(out[0].flags, ['bad-date', 'no-amount']);
  assert.deepEqual(out[2].flags, ['bad-date', 'no-amount', 'bad-balance']);
  assert.deepEqual(normaliseRows([]), []);
});

test('number-typed XLSX cells are read, not erased', () => {
  const t = one({ date: 45678, debit: 250, balance: 1000.5, ref: 4897694162092 });
  assert.deepEqual(t, { date: '2025-01-21', details: 'UPI/x', type: 'expense', amountPaise: 25000,
    balancePaise: 100050, ref: '4897694162092', flags: [] });
  const u = one({ credit: 250.5 });
  assert.deepEqual([u.type, u.amountPaise, u.flags], ['income', 25050, []]);
  assert.equal(one({ debit: 0 }).flags[0], 'zero-amount');
});

test('null and undefined cells are empty', () => {
  const t = one({ date: '1 Feb 2025', debit: null, credit: undefined, balance: null, ref: undefined });
  assert.deepEqual([t.amountPaise, t.balancePaise, t.ref, t.flags], [0, null, null, ['no-amount']]);
});

test('unreadable non-empty cells are flagged', () => {
  for (const bad of [NaN, Infinity, true, {}]) {
    assert.deepEqual(one({ date: bad, debit: 1 }).flags, ['bad-date']);
    assert.deepEqual(one({ debit: bad }).flags, ['bad-amount']);
    assert.deepEqual(one({ credit: bad }).type, 'income');
    assert.deepEqual(one({ debit: 1, balance: bad }).flags, ['bad-balance']);
  }
});

test('amounts: largest safe paise accepted, first unsafe rejected', () => {
  const ok = one({ debit: '90071992547409.91', balance: '90071992547409.91' });
  assert.deepEqual([ok.amountPaise, ok.balancePaise, ok.flags], [9007199254740991, 9007199254740991, []]);
  const bad = one({ debit: '90071992547409.92', balance: '90071992547409.92' });
  assert.deepEqual([bad.amountPaise, bad.balancePaise, bad.flags], [0, null, ['bad-amount', 'bad-balance']]);
  assert.deepEqual(one({ debit: '9007199254740991' }).flags, ['bad-amount']);
});
