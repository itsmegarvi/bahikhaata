import { test } from 'node:test';
import assert from 'node:assert/strict';
import { totals, byCategory, series, topMerchants, compareToPrevious } from '../src/aggregate.js';
import { periodRange } from '../src/dates.js';

const e = (date, amountPaise, o = {}) => ({
  id: `${date}-${amountPaise}`, type: 'expense', date, amountPaise, categoryId: 'food', ...o,
});

// Fixed data set around February 2025 (week of Mon 27 Jan to Sun 2 Feb straddles two months).
const DATA = [
  e('2025-01-31', 10000, { categoryId: 'food', merchant: 'Zomato' }),
  e('2025-02-01', 20000, { categoryId: 'food', subcategoryId: 'eatout', merchant: 'Swiggy' }),
  e('2025-02-02', 30000, { categoryId: 'travel', subcategoryId: 'fuel' }), // Sunday
  e('2025-02-03', 5000, { categoryId: 'food', subcategoryId: 'eatout', merchant: 'Zomato' }),
  e('2025-02-10', 7000, { categoryId: 'travel', subcategoryId: 'cab', merchant: 'Uber' }),
  e('2025-02-28', 1000, { categoryId: 'food' }),
  e('2025-03-01', 99900, { categoryId: 'food' }),
  { id: 'inc', type: 'income', date: '2025-02-05', amountPaise: 500000, categoryId: 'salary' },
  { id: 'xfer', type: 'transfer', date: '2025-02-05', amountPaise: 123400, categoryId: 'transfer' },
  e('2025-02-05', 88800, { deleted: true, merchant: 'Ghost' }),
];
const FEB = periodRange('month', '2025-02-15');

test('a Sunday expense belongs to its own Monday-to-Sunday week', () => {
  const week = periodRange('week', '2025-02-02');
  assert.deepEqual(week, { start: '2025-01-27', end: '2025-02-02' });
  assert.equal(totals(DATA, week).spentPaise, 10000 + 20000 + 30000);
  const next = periodRange('week', '2025-02-03');
  assert.equal(totals(DATA, next).spentPaise, 5000);
});

test('31 Jan and 1 Feb land in different months', () => {
  const jan = totals(DATA, periodRange('month', '2025-01-31'));
  const feb = totals(DATA, FEB);
  assert.equal(jan.spentPaise, 10000);
  assert.equal(feb.spentPaise, 20000 + 30000 + 5000 + 7000 + 1000);
});

test('totals: spent, income, count and daily average in integer paise', () => {
  const t = totals(DATA, FEB);
  assert.equal(t.spentPaise, 63000);
  assert.equal(t.incomePaise, 500000); // income is separate, never netted
  assert.equal(t.count, 5);
  assert.equal(t.dailyAvgPaise, 2250); // 63000 / 28 days
  assert.ok(Number.isInteger(t.dailyAvgPaise));
});

test('totals: daily average of a running period uses the days elapsed so far', () => {
  const t = totals(DATA, FEB, '2025-02-10');
  assert.equal(t.dailyAvgPaise, 6300); // 63000 / 10 days
  assert.equal(totals(DATA, FEB, '2025-04-01').dailyAvgPaise, 2250); // past period: full length
});

test('transfers add nothing to totals or byCategory', () => {
  const only = [{ id: 't', type: 'transfer', date: '2025-02-05', amountPaise: 999900, categoryId: 'transfer' }];
  assert.deepEqual(totals(only, FEB), { spentPaise: 0, incomePaise: 0, dailyAvgPaise: 0, count: 0 });
  assert.deepEqual(byCategory(only, FEB), []);
  assert.deepEqual(topMerchants(only, FEB, 5), []);
  assert.ok(series(only, 'month', '2025-02-10').every((p) => p.paise === 0));
  assert.deepEqual(compareToPrevious(only, 'month', '2025-02-10'), { previousPaise: 0, deltaPct: null });
});

test('income counts in incomePaise only and never appears in category charts', () => {
  const t = totals(DATA, FEB);
  assert.equal(t.incomePaise, 500000);
  assert.equal(t.spentPaise, 63000);
  assert.ok(!byCategory(DATA, FEB).some((c) => c.categoryId === 'salary'));
  const s = series(DATA, 'month', '2025-02-10');
  assert.equal(s.reduce((a, p) => a + p.paise, 0), 63000);
});

test('tombstones (deleted rows) are ignored everywhere', () => {
  assert.equal(totals(DATA, FEB).spentPaise, 63000);
  assert.ok(!topMerchants(DATA, FEB, 10).some((m) => m.merchant === 'Ghost'));
  const only = [e('2025-02-05', 5000, { deleted: true })];
  assert.equal(totals(only, FEB).count, 0);
  assert.deepEqual(byCategory(only, FEB), []);
  assert.deepEqual(compareToPrevious([e('2025-01-05', 5000, { deleted: true })], 'month', '2025-02-10'), { previousPaise: 0, deltaPct: null });
});

test('byCategory: sorted descending, shares sum to 1, subs grouped', () => {
  const cats = byCategory(DATA, FEB);
  assert.deepEqual(cats.map((c) => c.categoryId), ['travel', 'food']);
  assert.deepEqual(cats.map((c) => c.paise), [37000, 26000]);
  const sum = cats.reduce((a, c) => a + c.share, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  assert.equal(cats[0].share, 37000 / 63000);
  const travel = cats[0];
  assert.deepEqual(travel.subs, [
    { subcategoryId: 'fuel', paise: 30000 },
    { subcategoryId: 'cab', paise: 7000 },
  ]);
  // Food: eatout 25000 (20000 + 5000) and one expense without a subcategory (1000).
  assert.deepEqual(cats[1].subs, [
    { subcategoryId: 'eatout', paise: 25000 },
    { subcategoryId: null, paise: 1000 },
  ]);
  assert.equal(cats[1].subs.reduce((a, s) => a + s.paise, 0), cats[1].paise);
});

test('empty list gives zeroes and empty arrays, never NaN', () => {
  assert.deepEqual(totals([], FEB), { spentPaise: 0, incomePaise: 0, dailyAvgPaise: 0, count: 0 });
  assert.deepEqual(byCategory([], FEB), []);
  assert.deepEqual(topMerchants([], FEB, 5), []);
  assert.deepEqual(compareToPrevious([], 'week', '2025-02-10'), { previousPaise: 0, deltaPct: null });
  assert.equal(series([], 'week', '2025-02-10').length, 7);
});

test('series(week) is one point per day, Monday first', () => {
  const s = series(DATA, 'week', '2025-02-02');
  assert.equal(s.length, 7);
  assert.deepEqual(s.map((p) => p.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.deepEqual(s.map((p) => p.paise), [0, 0, 0, 0, 10000, 20000, 30000]);
});

test('series(month) for February 2025 has one point per week, weeks Monday to Sunday', () => {
  const s = series(DATA, 'month', '2025-02-15');
  // Weeks starting 27 Jan (only 1-2 Feb count), 3, 10, 17 and 24 Feb.
  assert.equal(s.length, 5);
  assert.deepEqual(s.map((p) => p.paise), [50000, 5000, 7000, 0, 1000]);
  assert.deepEqual(s.map((p) => p.label), ['1 Feb', '3 Feb', '10 Feb', '17 Feb', '24 Feb']);
});

test('series(year) is twelve months', () => {
  const s = series(DATA, 'year', '2025-06-01');
  assert.equal(s.length, 12);
  assert.equal(s[0].label, 'Jan');
  assert.equal(s[0].paise, 10000);
  assert.equal(s[1].paise, 63000);
  assert.equal(s[2].paise, 99900);
  assert.equal(s[11].label, 'Dec');
});

test('topMerchants: grouped, sorted, limited, expenses without a merchant ignored', () => {
  const top = topMerchants(DATA, FEB, 10);
  assert.deepEqual(top, [
    { merchant: 'Swiggy', paise: 20000, count: 1 },
    { merchant: 'Uber', paise: 7000, count: 1 },
    { merchant: 'Zomato', paise: 5000, count: 1 }, // the 31 Jan Zomato is outside February
  ]);
  assert.equal(topMerchants(DATA, FEB, 2).length, 2);
  const mixed = [e('2025-02-02', 100, { merchant: ' Zomato ' }), e('2025-02-03', 200, { merchant: 'zomato' }), e('2025-02-04', 50, { merchant: '  ' })];
  assert.deepEqual(topMerchants(mixed, FEB, 5), [{ merchant: 'Zomato', paise: 300, count: 2 }]);
});

test('compareToPrevious: percentage change, and null when the previous period is zero', () => {
  // Feb 63000 vs Jan 10000.
  assert.deepEqual(compareToPrevious(DATA, 'month', '2025-02-10'), { previousPaise: 10000, deltaPct: 530 });
  // Prior month of January 2025 (Dec 2024) has no data.
  const r = compareToPrevious(DATA, 'month', '2025-01-15');
  assert.equal(r.previousPaise, 0);
  assert.equal(r.deltaPct, null);
  // A decrease is negative: March 99900 -> April 0 is -100.
  assert.deepEqual(compareToPrevious(DATA, 'month', '2025-04-15'), { previousPaise: 99900, deltaPct: -100 });
  // Week: 27 Jan week 60000 vs the week before (nothing).
  assert.equal(compareToPrevious(DATA, 'week', '2025-02-02').deltaPct, null);
  assert.equal(compareToPrevious(DATA, 'week', '2025-02-05').previousPaise, 60000);
});
