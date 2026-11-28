import { test } from 'node:test';
import assert from 'node:assert/strict';
import { refKeyFor, planImport } from '../src/import/dedupe.js';

const txn = (date, amountPaise, details, o = {}) => ({
  date,
  details,
  type: 'expense',
  amountPaise,
  balancePaise: null,
  ref: null,
  flags: [],
  ...o,
});

const PAY = 'UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici';

// An ascending (oldest-first) statement. Two identical Rs 50 rows without a ref on 2025-02-02.
const ASC = [
  txn('2025-02-01', 25000, 'NEFT CR-HDFC0001234-ACME LTD-SALARY', { type: 'income', ref: 'N123' }),
  txn('2025-02-02', 5000, 'UPI TEA STALL'),
  txn('2025-02-02', 5000, 'UPI TEA STALL'),
  txn('2025-02-03', 12000, PAY),
];

const keysOf = (r) => r.toAdd.map((t) => t.refKey);

test('refKeyFor is deterministic 64-char lower-case hex', async () => {
  const a = await refKeyFor(ASC[1], 0);
  const b = await refKeyFor({ ...ASC[1] }, 0);
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('refKeyFor: occurrence distinguishes identical rows without a ref', async () => {
  assert.notEqual(await refKeyFor(ASC[1], 0), await refKeyFor(ASC[1], 1));
});

test('refKeyFor: different amount, type or date gives a different key', async () => {
  const base = await refKeyFor(ASC[1], 0);
  assert.notEqual(base, await refKeyFor({ ...ASC[1], amountPaise: 5001 }, 0));
  assert.notEqual(base, await refKeyFor({ ...ASC[1], type: 'income' }, 0));
  assert.notEqual(base, await refKeyFor({ ...ASC[1], date: '2025-02-03' }, 0));
  const r = await refKeyFor(ASC[0], 0);
  assert.notEqual(r, await refKeyFor({ ...ASC[0], type: 'expense' }, 0));
  assert.notEqual(r, await refKeyFor({ ...ASC[0], amountPaise: 25001 }, 0));
});

test('refKeyFor: details are normalised (case, whitespace) when there is no ref', async () => {
  assert.equal(
    await refKeyFor(txn('2025-02-02', 5000, '  upi   tea\tSTALL '), 0),
    await refKeyFor(ASC[1], 0),
  );
});

test('refKeyFor: with a ref the details do not matter', async () => {
  assert.equal(await refKeyFor(ASC[0], 0), await refKeyFor({ ...ASC[0], details: 'something else' }, 0));
});

test('refKeyFor: an empty or blank ref is treated as no ref', async () => {
  assert.equal(await refKeyFor({ ...ASC[1], ref: '' }, 0), await refKeyFor(ASC[1], 0));
  assert.equal(await refKeyFor({ ...ASC[1], ref: '   ' }, 0), await refKeyFor(ASC[1], 0));
});

test('first import with empty existing adds everything, keys unique', async () => {
  const r = await planImport(ASC, []);
  assert.equal(r.toAdd.length, ASC.length);
  assert.equal(r.skipped, 0);
  assert.equal(new Set(keysOf(r)).size, ASC.length);
  r.toAdd.forEach((t, i) => assert.equal(t.details, ASC[i].details)); // original order kept
});

test('importing the same list twice adds nothing the second time', async () => {
  const first = await planImport(ASC, []);
  const second = await planImport(ASC, first.toAdd.map((t) => ({ refKey: t.refKey })));
  assert.equal(second.toAdd.length, 0);
  assert.equal(second.skipped, ASC.length);
});

test('two identical same-day Rs 50 rows without ref: both import, re-import adds neither', async () => {
  const rows = [txn('2025-02-02', 5000, 'UPI TEA STALL'), txn('2025-02-02', 5000, 'UPI TEA STALL')];
  const first = await planImport(rows, []);
  assert.equal(first.toAdd.length, 2);
  assert.notEqual(first.toAdd[0].refKey, first.toAdd[1].refKey);
  const second = await planImport(rows, first.toAdd.map((t) => ({ refKey: t.refKey })));
  assert.equal(second.toAdd.length, 0);
  assert.equal(second.skipped, 2);
});

test('a third identical row on a later statement is still added', async () => {
  const two = [txn('2025-02-02', 5000, 'UPI TEA STALL'), txn('2025-02-02', 5000, 'UPI TEA STALL')];
  const first = await planImport(two, []);
  const three = [...two, txn('2025-02-02', 5000, 'UPI TEA STALL')];
  const r = await planImport(three, first.toAdd.map((t) => ({ refKey: t.refKey })));
  assert.equal(r.toAdd.length, 1);
  assert.equal(r.skipped, 2);
});

test('tombstoned refKeys are skipped', async () => {
  const first = await planImport(ASC, []);
  const existing = [{ refKey: first.toAdd[2].refKey, deleted: true }];
  const r = await planImport(ASC, existing);
  assert.equal(r.toAdd.length, ASC.length - 1);
  assert.equal(r.skipped, 1);
  assert.equal(r.toAdd.some((t) => t.refKey === first.toAdd[2].refKey), false);
});

test('descending statement gives identical refKeys to the ascending one', async () => {
  // Make the two same-day rows distinguishable by an extra field so we can line them up.
  const asc = [
    txn('2025-02-02', 5000, 'UPI TEA STALL', { balancePaise: 95000 }),
    txn('2025-02-02', 5000, 'UPI TEA STALL', { balancePaise: 90000 }),
    txn('2025-02-03', 5000, 'UPI TEA STALL', { balancePaise: 85000 }),
  ];
  const desc = [...asc].reverse();
  const a = await planImport(asc, [], { order: 'asc' });
  const d = await planImport(desc, [], { order: 'desc' });
  const byBal = (r) => Object.fromEntries(r.toAdd.map((t) => [t.balancePaise, t.refKey]));
  assert.deepEqual(byBal(d), byBal(a));
  // toAdd keeps the original (descending) list order
  assert.deepEqual(d.toAdd.map((t) => t.balancePaise), [85000, 90000, 95000]);
  // and re-importing the descending one after the ascending one adds nothing
  const again = await planImport(desc, a.toAdd.map((t) => ({ refKey: t.refKey })), { order: 'desc' });
  assert.equal(again.toAdd.length, 0);
  assert.equal(again.skipped, 3);
});

test('default order is ascending', async () => {
  const a = await planImport(ASC, []);
  const b = await planImport(ASC, [], { order: 'asc' });
  assert.deepEqual(keysOf(a), keysOf(b));
});

test('overlapping statements: only the new days are added', async () => {
  const janA = [
    txn('2025-01-10', 1000, 'UPI A'),
    txn('2025-01-12', 5000, 'UPI TEA STALL'),
    txn('2025-01-12', 5000, 'UPI TEA STALL'),
  ];
  const janB = [
    txn('2025-01-12', 5000, 'UPI TEA STALL'),
    txn('2025-01-12', 5000, 'UPI TEA STALL'),
    txn('2025-01-20', 7000, PAY, { ref: '412345678901' }),
    txn('2025-01-21', 5000, 'UPI TEA STALL'),
  ];
  const a = await planImport(janA, []);
  const b = await planImport(janB, a.toAdd.map((t) => ({ refKey: t.refKey })));
  assert.equal(b.skipped, 2);
  assert.deepEqual(b.toAdd.map((t) => t.date), ['2025-01-20', '2025-01-21']);
});

test('overlapping descending statement after an ascending one', async () => {
  const a = await planImport(ASC, []);
  const desc = [txn('2025-02-04', 300, 'UPI NEW'), ...[...ASC].reverse()];
  const r = await planImport(desc, a.toAdd.map((t) => ({ refKey: t.refKey })), { order: 'desc' });
  assert.equal(r.skipped, ASC.length);
  assert.deepEqual(r.toAdd.map((t) => t.details), ['UPI NEW']);
});

test('rows sharing the same ref+date+amount+type inside one import both get added with distinct keys', async () => {
  const rows = [
    txn('2025-02-05', 9900, 'UPI/DR/412345678901/X/SBIN/x@ybl', { ref: '412345678901' }),
    txn('2025-02-05', 9900, 'UPI/DR/412345678901/X/SBIN/x@ybl', { ref: '412345678901' }),
  ];
  const first = await planImport(rows, []);
  assert.equal(first.toAdd.length, 2);
  assert.notEqual(first.toAdd[0].refKey, first.toAdd[1].refKey);
  // the first one keeps the plain ref key (same as a lone row with that ref)
  assert.equal(first.toAdd[0].refKey, await refKeyFor(rows[0], 0));
  const second = await planImport(rows, first.toAdd.map((t) => ({ refKey: t.refKey })));
  assert.equal(second.toAdd.length, 0);
  assert.equal(second.skipped, 2);
});

test('a ref row and a no-ref row with the same values get different keys', async () => {
  const r = await planImport([txn('2025-02-05', 9900, 'X', { ref: 'R1' }), txn('2025-02-05', 9900, 'X')], []);
  assert.equal(r.toAdd.length, 2);
  assert.notEqual(r.toAdd[0].refKey, r.toAdd[1].refKey);
});

test('different type or amount on the same day are not numbered together', async () => {
  const rows = [
    txn('2025-02-02', 5000, 'UPI TEA STALL'),
    txn('2025-02-02', 5000, 'UPI TEA STALL', { type: 'income' }),
    txn('2025-02-02', 5001, 'UPI TEA STALL'),
  ];
  const r = await planImport(rows, []);
  assert.equal(r.toAdd[0].refKey, await refKeyFor(rows[0], 0));
  assert.equal(r.toAdd[1].refKey, await refKeyFor(rows[1], 0));
  assert.equal(r.toAdd[2].refKey, await refKeyFor(rows[2], 0));
});

test('empty txns list', async () => {
  assert.deepEqual(await planImport([], []), { toAdd: [], skipped: 0 });
});

test('inputs are not mutated and toAdd items are new objects', async () => {
  const rows = structuredClone(ASC);
  const existing = [{ refKey: 'abc', deleted: true }];
  const snapRows = structuredClone(rows);
  const snapEx = structuredClone(existing);
  const r = await planImport(rows, existing, { order: 'desc' });
  assert.deepEqual(rows, snapRows);
  assert.deepEqual(existing, snapEx);
  r.toAdd.forEach((t, i) => {
    assert.notEqual(t, rows[i]);
    assert.notEqual(t.flags, rows[i].flags);
  });
});

// --- refKeys must not depend on rule-altered types (originalType) ---
import { applyRules } from '../src/import/rules.js';

const MIXED = [
  txn('2025-03-01', 150000, 'CARD PAYMENT 4111', { ref: 'CP1' }),
  txn('2025-03-01', 5000, 'CARD PAYMENT CASHBACK'),
  txn('2025-03-02', 5000, 'CARD PAYMENT CASHBACK'),
  txn('2025-03-02', 5000, 'CARD PAYMENT CASHBACK'),
  txn('2025-03-03', 9900, 'UPI/DR/412345678901/X/SBIN/x@ybl', { ref: '412345678901' }),
  txn('2025-03-03', 2000, 'CARD PAYMENT REFUND', { type: 'income' }),
];
const TRANSFER_RULE = { match: 'card payment', categoryId: 'transfer', type: 'transfer' };

test('refKeys are identical whether or not a transfer rule re-typed the rows', async () => {
  const plain = await planImport(MIXED, []);
  const ruled = await planImport(MIXED.map((t) => applyRules(t, [TRANSFER_RULE])), []);
  assert.deepEqual(keysOf(ruled), keysOf(plain));
  const plainDesc = await planImport([...MIXED].reverse(), [], { order: 'desc' });
  const ruledDesc = await planImport([...MIXED].reverse().map((t) => applyRules(t, [TRANSFER_RULE])), [], { order: 'desc' });
  assert.deepEqual(keysOf(ruledDesc), keysOf(plainDesc));
});

test('re-importing after adding a transfer rule adds nothing', async () => {
  const first = await planImport(MIXED, []);
  const again = await planImport(
    MIXED.map((t) => applyRules(t, [TRANSFER_RULE])),
    first.toAdd.map((t) => ({ refKey: t.refKey })),
  );
  assert.equal(again.toAdd.length, 0);
  assert.equal(again.skipped, MIXED.length);
});

test('refKeyFor uses originalType over type', async () => {
  const t = MIXED[1];
  assert.equal(await refKeyFor({ ...t, type: 'transfer', originalType: 'expense' }, 0), await refKeyFor(t, 0));
});

// Task 14 review: a PDF line wrap must not change the key (cross-format overlap, spec 7.4).
test('refKeyFor: PDF-wrapped and CSV text of the same row give the same key (no ref)', async () => {
  const pdf = txn('2026-11-03', 500000, 'TO TRANSFER-UPI/DR/622222222222/CRED C LUB/AXIS/cred.club@axisb/card bill');
  const csv = txn('2026-11-03', 500000, 'TO TRANSFER-UPI/DR/622222222222/CRED CLUB/AXIS/cred.club@axisb/card bill');
  assert.equal(await refKeyFor(pdf, 0), await refKeyFor(csv, 0));
  // Punctuation is kept: a different character still gives a different key.
  assert.notEqual(await refKeyFor(pdf, 0), await refKeyFor({ ...csv, details: csv.details.replace('/AXIS/', '-AXIS/') }, 0));
});

test('refKeyFor: a ref wrapped over two PDF lines keys like the CSV ref', async () => {
  const pdf = txn('2026-11-05', 200000, 'TRANSFER TO 4897 691162093', { ref: 'TRANSFER TO 4897 691162093' });
  const csv = txn('2026-11-05', 200000, 'TRANSFER TO 4897691162093', { ref: 'TRANSFER TO 4897691162093' });
  assert.equal(await refKeyFor(pdf, 0), await refKeyFor(csv, 0));
  assert.equal(await refKeyFor({ ...pdf, ref: 'N1 23' }, 0), await refKeyFor({ ...pdf, ref: 'N123' }, 0));
});

test('a PDF import then the overlapping CSV of the same statement adds nothing', async () => {
  const pdf = [
    txn('2026-11-03', 500000, 'UPI/DR/622222222222/CRED C LUB/AXIS'),
    txn('2026-11-05', 200000, 'TRANSFER TO 4897 691162093', { ref: 'IMPS 1234 5678' }),
    txn('2026-11-06', 5000, 'UPI TEA ST ALL'),
    txn('2026-11-06', 5000, 'UPI TEA STALL'),
  ];
  const csv = [
    txn('2026-11-03', 500000, 'UPI/DR/622222222222/CRED CLUB/AXIS'),
    txn('2026-11-05', 200000, 'TRANSFER TO 4897691162093', { ref: 'IMPS 12345678' }),
    txn('2026-11-06', 5000, 'UPI TEA STALL'),
    txn('2026-11-06', 5000, 'UPI TEA STALL'),
  ];
  const first = await planImport(pdf, []);
  assert.equal(first.toAdd.length, 4);
  // The two same-day tea rows still get distinct occurrence numbers within one import.
  assert.equal(new Set(keysOf(first)).size, 4);
  const second = await planImport(csv, first.toAdd.map((t) => ({ refKey: t.refKey })));
  assert.equal(second.toAdd.length, 0);
  assert.equal(second.skipped, 4);
});
