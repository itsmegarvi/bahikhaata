import { test } from 'node:test';
import assert from 'node:assert/strict';
import { balanceCoverage, balanceMessage, verifyBalances } from '../src/import/balance.js';

const row = (type, amountPaise, balancePaise, flags = []) => ({
  date: '2026-11-01', details: 'x', type, amountPaise, balancePaise, ref: null, flags: [...flags],
});
const MM = 'balance-mismatch';
const flagsOf = (r) => r.txns.map((t) => t.flags);

// opening 1000.00; -100, -50, +500, -200, -25 -> 900, 850, 1350, 1150, 1125 (rupees x100)
const asc = () => [
  row('expense', 10000, 90000), row('expense', 5000, 85000), row('income', 50000, 135000),
  row('expense', 20000, 115000), row('expense', 2500, 112500),
];
const descOf = (l) => [...l].reverse();

test('consistent ascending list', () => {
  const l = asc();
  const r = verifyBalances(l, 100000);
  assert.deepEqual(r, { txns: l, ok: true, closingMatches: true, order: 'asc' });
  assert.deepEqual(flagsOf(r), [[], [], [], [], []]);
});

test('consistent descending list keeps original order', () => {
  const l = descOf(asc());
  const r = verifyBalances(l, 100000);
  assert.deepEqual(r, { txns: l, ok: true, closingMatches: true, order: 'desc' });
});

test('without opening: closingMatches null, first row not checked', () => {
  const r = verifyBalances(asc());
  assert.equal(r.ok, true);
  assert.equal(r.closingMatches, null);
  assert.equal(r.order, 'asc');
});

test('one corrupted amount flags only that row (balances authoritative)', () => {
  const l = asc();
  l[2].amountPaise = 51000;
  const r = verifyBalances(l, 100000);
  assert.deepEqual(flagsOf(r), [[], [], [MM], [], []]);
  assert.equal(r.ok, false);
  assert.equal(r.closingMatches, false);
  assert.equal(r.order, 'asc');
});

test('one corrupted balance flags that row and the next', () => {
  const l = asc();
  l[1].balancePaise = 84000;
  const r = verifyBalances(l, 100000);
  assert.deepEqual(flagsOf(r), [[], [MM], [MM], [], []]);
  assert.equal(r.ok, false);
  assert.equal(r.closingMatches, true);
});

test('corrupted amount in descending list flags that row only', () => {
  const l = descOf(asc());
  l[2].amountPaise = 51000; // same chronological row 2
  const r = verifyBalances(l, 100000);
  assert.equal(r.order, 'desc');
  assert.deepEqual(flagsOf(r), [[], [], [MM], [], []]);
});

test('corrupted balance in descending list flags that row and the next chronological one', () => {
  const l = descOf(asc());
  l[3].balancePaise = 84000; // chronological row 1
  const r = verifyBalances(l, 100000);
  assert.equal(r.order, 'desc');
  assert.deepEqual(flagsOf(r), [[], [], [MM], [MM], []]);
});

test('opening checked against first chronological row (asc)', () => {
  const r = verifyBalances(asc(), 100100);
  assert.deepEqual(flagsOf(r), [[MM], [], [], [], []]);
  assert.equal(r.ok, false);
  assert.equal(r.closingMatches, false);
});

test('opening checked against LAST row of a descending list', () => {
  const r = verifyBalances(descOf(asc()), 100100);
  assert.equal(r.order, 'desc');
  assert.deepEqual(flagsOf(r), [[], [], [], [], [MM]]);
});

test('null balances are skipped without a flag', () => {
  const l = asc();
  l[0].balancePaise = null;
  l[4].balancePaise = null;
  const r = verifyBalances(l, 100000);
  assert.deepEqual(flagsOf(r), [[], [], [], [], []]);
  assert.equal(r.ok, true);
  assert.equal(r.closingMatches, null); // last chronological balance unknown
});

test('comparison sums intervening null-balance rows', () => {
  const l = asc();
  l[1].balancePaise = null;
  l[2].balancePaise = null;
  let r = verifyBalances(l, 100000);
  assert.deepEqual(flagsOf(r), [[], [], [], [], []]);
  l[3].balancePaise = 115100; // wrong
  r = verifyBalances(l, 100000);
  assert.deepEqual(flagsOf(r), [[], [], [], [MM], [MM]]);
});

test('null balances at the start accumulate against opening', () => {
  const l = asc();
  l[0].balancePaise = null;
  l[1].balancePaise = null;
  assert.deepEqual(flagsOf(verifyBalances(l, 100000)), [[], [], [], [], []]);
  assert.deepEqual(flagsOf(verifyBalances(l, 100001)), [[], [], [MM], [], []]);
});

test('null balances in a descending list', () => {
  const l = descOf(asc());
  l[2].balancePaise = null;
  const r = verifyBalances(l, 100000);
  assert.equal(r.order, 'desc');
  assert.deepEqual(flagsOf(r), [[], [], [], [], []]);
});

test('every balance null: ok true, closingMatches null', () => {
  const l = asc().map((t) => ({ ...t, balancePaise: null }));
  const r = verifyBalances(l, 100000);
  assert.deepEqual(r, { txns: l, ok: true, closingMatches: null, order: 'asc' });
});

test('already-flagged rows still get the flag, once, flags independent', () => {
  const l = asc();
  l[1].flags = ['bad-amount'];
  l[1].amountPaise = 0;
  l[2].flags = [MM];
  l[3].flags = ['bad-balance'];
  l[3].balancePaise = 1;
  const r = verifyBalances(l, 100000);
  assert.deepEqual(r.txns[1].flags, ['bad-amount', MM]);
  assert.deepEqual(r.txns[2].flags, [MM]); // pre-existing flag kept, not duplicated
  assert.deepEqual(r.txns[3].flags, ['bad-balance', MM]);
  assert.deepEqual(r.txns[4].flags, [MM]);
});

test('closingMatches false when only the last balance is known and wrong', () => {
  const l = asc().map((t, i) => ({ ...t, balancePaise: i === 4 ? 112600 : null }));
  const r = verifyBalances(l, 100000);
  assert.deepEqual(flagsOf(r), [[], [], [], [], [MM]]);
  assert.equal(r.closingMatches, false);
  assert.equal(r.ok, false);
});

test('input is not mutated; outputs are new objects with copied flags', () => {
  const l = asc();
  l[2].amountPaise = 51000;
  const snapshot = JSON.parse(JSON.stringify(l));
  const r = verifyBalances(l, 100000);
  assert.deepEqual(l, snapshot);
  r.txns.forEach((t, i) => {
    assert.notEqual(t, l[i]);
    assert.notEqual(t.flags, l[i].flags);
  });
});

test('empty and single-row lists', () => {
  assert.deepEqual(verifyBalances([]), { txns: [], ok: true, closingMatches: null, order: 'asc' });
  assert.deepEqual(verifyBalances([], 5), { txns: [], ok: true, closingMatches: null, order: 'asc' });
  const one = [row('income', 500, 100500)];
  assert.deepEqual(verifyBalances(one, 100000), { txns: one, ok: true, closingMatches: true, order: 'asc' });
  assert.deepEqual(verifyBalances(one).closingMatches, null);
  assert.deepEqual(flagsOf(verifyBalances(one, 1)), [[MM]]);
});

test('ties go to ascending', () => {
  // two rows, balances inconsistent both ways
  const l = [row('expense', 100, 5000), row('expense', 100, 9000)];
  const r = verifyBalances(l);
  assert.equal(r.order, 'asc');
});

test('negative DR balances crossing zero', () => {
  // opening 50.00; -80 -> -30.00 (DR); +100 -> 70.00; -100 -> -30.00
  const l = [row('expense', 8000, -3000), row('income', 10000, 7000), row('expense', 10000, -3000)];
  const r = verifyBalances(l, 5000);
  assert.deepEqual(r, { txns: l, ok: true, closingMatches: true, order: 'asc' });
  const d = descOf(l);
  assert.deepEqual(verifyBalances(d, 5000), { txns: d, ok: true, closingMatches: true, order: 'desc' });
  l[1].balancePaise = -7000;
  assert.deepEqual(flagsOf(verifyBalances(l, 5000)), [[], [MM], [MM]]);
});

// I3 (final review): the preview must not claim the balance checked out when nothing was checked.
test('balanceCoverage counts the rows whose balance arithmetic was evaluated, and the readable balances', () => {
  assert.deepEqual(balanceCoverage(asc()), { checked: 4, readable: 5 }); // no opening: first row is the anchor
  assert.deepEqual(balanceCoverage(asc(), 100000), { checked: 5, readable: 5 });
  assert.deepEqual(balanceCoverage(descOf(asc()), 100000, 'desc'), { checked: 5, readable: 5 });
  const some = asc().map((t, i) => (i === 1 || i === 3 ? { ...t, balancePaise: null } : t));
  assert.deepEqual(balanceCoverage(some), { checked: 2, readable: 3 });
  assert.deepEqual(balanceCoverage(asc().map((t) => ({ ...t, balancePaise: null })), 100000), { checked: 0, readable: 0 });
  assert.deepEqual(balanceCoverage([]), { checked: 0, readable: 0 });
});

test('balanceMessage: nothing checked, partly checked, all checked, mismatch', () => {
  assert.deepEqual(balanceMessage({ ok: true, checked: 0, total: 5, readable: 0 }),
    { good: false, text: 'No balances could be read, so rows could not be verified.' });
  assert.deepEqual(balanceMessage({ ok: true, checked: 0, total: 5, readable: 1 }),
    { good: false, text: 'Not enough balances could be read, so rows could not be verified.' });
  assert.deepEqual(balanceMessage({ ok: true, checked: 4, total: 5, readable: 5 }),
    { good: true, text: '4 of 5 rows verified: the running balance checks out on those.' });
  assert.deepEqual(balanceMessage({ ok: true, checked: 5, total: 5, readable: 5 }),
    { good: true, text: 'Running balance checks out on every row.' });
  assert.equal(balanceMessage({ ok: false, checked: 5, total: 5, readable: 5 }).good, false);
  assert.match(balanceMessage({ ok: false, checked: 5, total: 5, readable: 5 }).text, /does not add up/);
});
