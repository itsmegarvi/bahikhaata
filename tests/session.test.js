// Preview model for the statement import (src/import/session.js): pure orchestration of
// normalise -> verify -> plan -> rules -> merge candidates, and the final row decisions.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPreview, finalRows, flagWords, defaultCategoryFor, ruleFromRow, fileKind, matrixWithMapping, parseSheets,
  previewDiffers, hasTable,
} from '../src/import/session.js';
import { planImport } from '../src/import/dedupe.js';
import { normaliseRows } from '../src/import/normalise.js';

const raw = (date, details, debit, credit, balance, ref = '') => ({ date, details, debit, credit, balance, ref, page: 1 });

// Opening 10,000.00; four rows, oldest first, balances consistent.
const ROWS = [
  raw('01-11-2026', 'UPI/DR/111111111111/ZOMATO/SBIN/zomato@okaxis', '250.00', '', '9,750.00'),
  raw('02-11-2026', 'NEFT SALARY ACME', '', '50,000.00', '59,750.00', 'N123'),
  raw('03-11-2026', 'CRED CLUB CARD BILL', '5,000.00', '', '54,750.00'),
  raw('05-11-2026', 'UPI/DR/222222222222/SWIGGY/HDFC/swiggy@hdfc', '400.00', '', '54,350.00'),
];
const CATS = [
  { id: 'food', name: 'Food', kind: 'expense' },
  { id: 'other', name: 'Other', kind: 'expense' },
  { id: 'old', name: 'Old', kind: 'expense', archived: true },
  { id: 'inc', name: 'Income', kind: 'income' },
  { id: 'tr', name: 'Transfer', kind: 'transfer' },
];

describe('buildPreview', () => {
  test('happy path: order, balance check, merchants, rule suggestions, totals', async () => {
    const rules = [{ match: 'zomato', categoryId: 'food' }, { match: 'cred club', categoryId: 'tr', type: 'transfer' }];
    const m = await buildPreview({ rows: ROWS, headerFound: true, existing: [], manual: [], rules, opening: 1000000 });
    assert.equal(m.empty, false);
    assert.equal(m.order, 'asc');
    assert.equal(m.ok, true);
    assert.equal(m.closingMatches, true);
    assert.equal(m.totalRows, 4);
    assert.equal(m.rows.length, 4);
    assert.equal(m.skipped, 0);
    assert.equal(m.firstDate, '2026-11-01');
    assert.equal(m.lastDate, '2026-11-05');
    const [z, sal, cred, sw] = m.rows;
    assert.equal(z.merchant, 'ZOMATO');
    assert.equal(z.vpa, 'zomato@okaxis');
    assert.equal(z.txn.categoryId, 'food');
    assert.equal(cred.txn.type, 'transfer');
    assert.equal(cred.txn.originalType, 'expense');
    assert.equal(sal.merchant, null);
    assert.equal(sw.txn.categoryId, undefined);
    for (const r of m.rows) assert.match(r.txn.refKey, /^[0-9a-f]{64}$/);

    const out = finalRows(m, { categories: CATS });
    assert.equal(out.totals.rows, 4);
    assert.equal(out.totals.expensePaise, 25000 + 40000); // transfer excluded
    assert.equal(out.totals.incomePaise, 5000000);
    assert.equal(out.totals.uncategorised, 2); // salary and swiggy
    assert.equal(out.canImport, false);
  });

  test('refKeys are planImport\'s, on the statement direction, unaffected by rules', async () => {
    const m = await buildPreview({ rows: ROWS, headerFound: true, rules: [{ match: 'cred', categoryId: 'tr', type: 'transfer' }] });
    const plain = await planImport(normaliseRows(ROWS), [], { order: 'asc' });
    assert.deepEqual(m.rows.map((r) => r.txn.refKey), plain.toAdd.map((t) => t.refKey));
  });

  test('descending statement: order desc, still balanced', async () => {
    const m = await buildPreview({ rows: [...ROWS].reverse(), headerFound: true });
    assert.equal(m.order, 'desc');
    assert.equal(m.ok, true);
    assert.equal(m.firstDate, '2026-11-01');
    const asc = await buildPreview({ rows: ROWS, headerFound: true });
    assert.deepEqual(new Set(m.rows.map((r) => r.txn.refKey)), new Set(asc.rows.map((r) => r.txn.refKey)));
  });

  test('a corrupted amount is flagged balance-mismatch and described in plain words', async () => {
    const bad = ROWS.map((r) => ({ ...r }));
    bad[2].debit = '5,500.00';
    const m = await buildPreview({ rows: bad, headerFound: true });
    assert.equal(m.ok, false);
    assert.deepEqual(m.rows[2].txn.flags, ['balance-mismatch']);
    const out = finalRows(m, { categories: CATS });
    assert.equal(out.totals.review, 1);
    assert.match(out.items[2].notes.join(' '), /balance/i);
    assert.equal(flagWords('bad-date'), 'Date not recognised');
  });

  test('opening balance that does not fit gives closingMatches false', async () => {
    const m = await buildPreview({ rows: ROWS, headerFound: true, opening: 900000 });
    assert.equal(m.closingMatches, false);
    assert.equal(m.ok, false);
  });

  test('zero rows or no header is empty, never a success', async () => {
    assert.equal((await buildPreview({ rows: [], headerFound: true })).empty, true);
    assert.equal((await buildPreview({ rows: ROWS, headerFound: false })).empty, true);
    assert.equal((await buildPreview({ rows: ROWS, headerFound: false, override: true })).empty, false);
  });

  test('duplicates are skipped; no-ref duplicates on the first/last date are offered as edge rows', async () => {
    const all = await buildPreview({ rows: ROWS, headerFound: true });
    const existing = all.rows.map((r) => ({ refKey: r.txn.refKey }));
    const m = await buildPreview({ rows: ROWS, headerFound: true, existing });
    assert.equal(m.rows.length, 0);
    assert.equal(m.skipped, 4);
    // 01-11 (first date, no ref) and 05-11 (last date, no ref); salary has a ref, 03-11 is mid.
    assert.deepEqual(m.edge.map((r) => r.txn.date), ['2026-11-01', '2026-11-05']);
    const none = finalRows(m, { categories: CATS });
    assert.equal(none.toAdd.length, 0);
    const edits = new Map([[m.edge[0].idx, { categoryId: 'food' }], [m.edge[1].idx, { categoryId: 'food' }]]);
    const inc = finalRows(m, { categories: CATS, edits, includeEdge: new Set([m.edge[0].idx]) });
    assert.equal(inc.toAdd.length, 1);
    assert.equal(inc.toAdd[0].refKey, m.edge[0].txn.refKey);
  });

  test('a unique merge offer (one row, one manual entry) defaults to merged; unticking imports it as a new row', async () => {
    const manual = [{ id: 'm1', source: 'manual', type: 'expense', amountPaise: 25000, date: '2026-10-30', categoryId: 'food', createdAt: 1 }];
    const m = await buildPreview({ rows: ROWS, headerFound: true, manual });
    assert.equal(m.rows[0].merge.id, 'm1');
    assert.equal(m.rows[0].mergeDefault, true);
    const edits = new Map(m.rows.map((r) => [r.idx, { categoryId: r.txn.type === 'income' ? 'inc' : 'other' }]));
    const a = finalRows(m, { categories: CATS, edits });
    assert.equal(a.toAdd.length, 4);
    assert.deepEqual([...a.merges], [[0, 'm1']]);
    assert.equal(a.toAdd[0].refKey, m.rows[0].txn.refKey);
    edits.set(m.rows[0].idx, { categoryId: 'food', merge: false });
    const b = finalRows(m, { categories: CATS, edits });
    assert.equal(b.merges.size, 0);
    assert.equal(b.toAdd[0].categoryId, 'food');
  });

  test('two competing rows for one manual entry: the offer is shown but not ticked', async () => {
    const rows = [
      raw('01-11-2026', 'UPI/DR/111111111111/ZOMATO/SBIN/z@okaxis', '250.00', '', ''),
      raw('02-11-2026', 'UPI/DR/222222222222/SWIGGY/HDFC/s@hdfc', '250.00', '', ''),
    ];
    const manual = [{ id: 'm1', source: 'manual', type: 'expense', amountPaise: 25000, date: '2026-11-02', categoryId: 'food', createdAt: 1 }];
    const m = await buildPreview({ rows, headerFound: true, manual });
    const offered = m.rows.filter((r) => r.merge);
    assert.equal(offered.length, 1);
    assert.equal(offered[0].mergeDefault, false);
    const edits = new Map(m.rows.map((r) => [r.idx, { categoryId: 'other' }]));
    const out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.merges.size, 0);
    assert.equal(out.toAdd.length, 2); // both rows are new until the user ticks the offer
    assert.match(out.items.find((i) => i.row.merge).notes.join(' '), /match/i);
    edits.set(offered[0].idx, { categoryId: 'other', merge: true });
    assert.deepEqual([...finalRows(m, { categories: CATS, edits }).merges.values()], ['m1']);
  });

  test('two competing manual entries for one row: the offer is shown but not ticked', async () => {
    const manual = [
      { id: 'm1', source: 'manual', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'food', createdAt: 1 },
      { id: 'm2', source: 'manual', type: 'expense', amountPaise: 25000, date: '2026-11-02', categoryId: 'food', createdAt: 2 },
    ];
    const m = await buildPreview({ rows: ROWS, headerFound: true, manual });
    assert.equal(m.rows[0].merge.id, 'm1');
    assert.equal(m.rows[0].mergeDefault, false);
    const out = finalRows(m, { categories: CATS, edits: new Map([[0, { categoryId: 'food' }]]) });
    assert.equal(out.merges.size, 0);
    assert.equal(out.items[0].merge, false);
  });

  // I3: the model says how much the balance check covered, so the preview never claims success
  // for a file whose balances could not be read.
  test('balance coverage: no Balance column -> nothing checked; full balances with opening -> every row', async () => {
    const noBal = ROWS.map((r) => ({ ...r, balance: '' }));
    const m = await buildPreview({ rows: noBal, headerFound: true });
    assert.equal(m.ok, true);
    assert.equal(m.checked, 0);
    assert.equal(m.readable, 0);
    const full = await buildPreview({ rows: ROWS, headerFound: true, opening: 1000000 });
    assert.equal(full.checked, 4);
    assert.equal(full.readable, 4);
    assert.equal((await buildPreview({ rows: ROWS, headerFound: true })).checked, 3);
  });

  test('possible duplicate: same date, amount and direction as a row from an earlier import', async () => {
    // e.g. the same statement imported before as a CSV whose narration differs from this PDF.
    const imported = [{ id: 'x1', source: 'import', refKey: 'k-old', importId: 'imp-old', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'food' }];
    const m = await buildPreview({ rows: ROWS, headerFound: true, imported });
    assert.deepEqual(m.rows[0].txn.flags, ['possible-duplicate']);
    assert.deepEqual(m.rows.slice(1).map((r) => r.txn.flags), [[], [], []]);
    assert.equal(flagWords('possible-duplicate'), 'Looks already imported');
    const edits = new Map(m.rows.map((r) => [r.idx, { categoryId: r.txn.type === 'income' ? 'inc' : 'other' }]));
    let out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.items[0].include, false); // unchecked by default
    assert.deepEqual(out.items[0].problems, []); // not blocked
    assert.equal(out.totals.review, 1); // counted as needing review even while unticked
    assert.equal(out.totals.excluded, 0); // not "skipped by you"
    assert.equal(out.toAdd.length, 3);
    assert.equal(out.canImport, true);
    edits.set(0, { categoryId: 'food', exclude: false }); // "include anyway"
    out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.toAdd.length, 4);
    assert.equal(out.totals.review, 1);
  });

  // I4 (final review): one-to-one matching. A stored row already accounted for by an exact skip in
  // this file does not flag another new row, and each stored row flags at most one new row.
  test('resumed import: a new row sharing date and amount with a row this file already skipped is not flagged', async () => {
    // Two different ₹250 payments on 01-11; the first was saved by an earlier, partly failed import.
    const rows = [
      raw('01-11-2026', 'UPI/DR/111111111111/ZOMATO/SBIN/zomato@okaxis', '250.00', '', '9,750.00'),
      raw('01-11-2026', 'UPI/DR/333333333333/CHAAYOS/SBIN/chaayos@okaxis', '250.00', '', '9,500.00'),
    ];
    const keys = await buildPreview({ rows, headerFound: true });
    const saved = keys.rows[0].txn.refKey;
    const existing = [{ refKey: saved }];
    const imported = [{ id: 'x1', source: 'import', refKey: saved, importId: 'imp-1', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'food' }];
    const m = await buildPreview({ rows, headerFound: true, existing, imported });
    assert.equal(m.skipped, 1);
    assert.equal(m.rows.length, 1);
    assert.deepEqual(m.rows[0].txn.flags, []); // ticked by default
    assert.equal(finalRows(m, { categories: CATS, edits: new Map([[m.rows[0].idx, { categoryId: 'food' }]]) }).items[0].include, true);
  });

  test('one stored row flags at most one new row', async () => {
    const rows = [
      raw('01-11-2026', 'UPI/DR/111111111111/ZOMATO/SBIN/zomato@okaxis', '250.00', '', '9,750.00'),
      raw('01-11-2026', 'UPI/DR/333333333333/CHAAYOS/SBIN/chaayos@okaxis', '250.00', '', '9,500.00'),
    ];
    // A CSV import of the same day saved one ₹250 row under a key this PDF does not produce.
    const imported = [{ id: 'x1', source: 'import', refKey: 'k-csv', importId: 'imp-csv', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'food' }];
    const m = await buildPreview({ rows, headerFound: true, imported });
    assert.deepEqual(m.rows.map((r) => r.txn.flags.includes('possible-duplicate')), [true, false]);
  });

  test('a transfer from an earlier import still matches on the statement direction', async () => {
    const imported = [{ id: 'x1', source: 'import', refKey: 'k', importId: 'i', type: 'transfer', amountPaise: 500000, date: '2026-11-03', categoryId: 'tr' }];
    const m = await buildPreview({ rows: ROWS, headerFound: true, imported });
    assert.deepEqual(m.rows.map((r) => r.txn.flags.includes('possible-duplicate')), [false, false, true, false]);
  });

  test('a row matching only an unlinked manual entry stays on the merge path, not flagged', async () => {
    const manual = [{ id: 'm1', source: 'manual', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'food', createdAt: 1 }];
    const m = await buildPreview({ rows: ROWS, headerFound: true, manual, imported: [] });
    assert.equal(m.rows[0].merge.id, 'm1');
    assert.deepEqual(m.rows[0].txn.flags, []);
  });

  test('bad-date and zero-amount rows block import until fixed or excluded', async () => {
    const rows = [raw('31-02-2026', 'X', '10.00', '', ''), raw('01-11-2026', 'Y', '', '', '')];
    const m = await buildPreview({ rows, headerFound: true });
    assert.deepEqual(m.rows[0].txn.flags, ['bad-date']);
    const edits = new Map([[0, { categoryId: 'other' }], [1, { categoryId: 'other' }]]);
    let out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.totals.blocked, 2);
    assert.equal(out.canImport, false);
    assert.deepEqual(out.items.map((i) => i.problems), [['date'], ['amount']]);
    edits.set(0, { categoryId: 'other', date: '2026-02-28' });
    edits.set(1, { categoryId: 'other', exclude: true });
    out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.canImport, true);
    assert.equal(out.totals.excluded, 1);
    assert.equal(out.toAdd.length, 1);
    assert.equal(out.toAdd[0].date, '2026-02-28');
    assert.equal(out.toAdd[0].refKey, m.rows[0].txn.refKey); // key stays the statement's
    edits.set(1, { categoryId: 'other', amountPaise: 1500 });
    out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.toAdd[1].amountPaise, 1500);
  });

  test('picking a transfer category makes the row a transfer; another category restores the bank direction', async () => {
    const m = await buildPreview({ rows: ROWS, headerFound: true, rules: [{ match: 'cred', categoryId: 'tr', type: 'transfer' }] });
    const edits = new Map([[0, { categoryId: 'tr' }], [2, { categoryId: 'other' }]]);
    const out = finalRows(m, { categories: CATS, edits });
    assert.equal(out.items[0].type, 'transfer');
    assert.equal(out.items[2].type, 'expense');
  });

  test('archived or unknown categories count as uncategorised', async () => {
    const m = await buildPreview({ rows: ROWS.slice(0, 1), headerFound: true, rules: [{ match: 'zomato', categoryId: 'old' }] });
    assert.equal(finalRows(m, { categories: CATS }).totals.uncategorised, 1);
  });

  test('commit rows carry exactly the expense fields', async () => {
    const m = await buildPreview({ rows: ROWS.slice(0, 1), headerFound: true, rules: [{ match: 'zomato', categoryId: 'food', subcategoryId: 'zs' }] });
    const [row] = finalRows(m, { categories: CATS }).toAdd;
    assert.deepEqual(Object.keys(row).sort(), ['amountPaise', 'categoryId', 'date', 'merchant', 'refKey', 'subcategoryId', 'type']);
    assert.equal(row.merchant, 'ZOMATO');
  });

  test('merchant falls back to the narration when extraction fails', async () => {
    const m = await buildPreview({ rows: [ROWS[1]], headerFound: true });
    const [row] = finalRows(m, { categories: CATS, edits: new Map([[0, { categoryId: 'inc' }]]) }).toAdd;
    assert.equal(row.merchant, 'NEFT SALARY ACME');
  });
});

describe('previewDiffers', () => {
  const snap = async (input, edits = new Map()) => {
    const model = await buildPreview({ rows: ROWS, headerFound: true, ...input });
    return { model, out: finalRows(model, { categories: CATS, edits }) };
  };
  const manual = [{ id: 'm1', source: 'manual', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'food', createdAt: 1 }];

  test('the same inputs do not differ', async () => {
    assert.equal(previewDiffers(await snap({ manual }), await snap({ manual })), false);
  });

  test('rows imported meanwhile (skipped count and toAdd change) differ', async () => {
    const a = await snap({});
    const existing = a.model.rows.map((r) => ({ refKey: r.txn.refKey }));
    assert.equal(previewDiffers(a, await snap({ existing })), true);
    assert.equal(previewDiffers(a, await snap({ existing: existing.slice(0, 1) })), true);
  });

  test('a new merge offer, a changed merge target or a new flag differ', async () => {
    const a = await snap({});
    assert.equal(previewDiffers(a, await snap({ manual })), true);
    assert.equal(previewDiffers(await snap({ manual }), await snap({ manual: [{ ...manual[0], id: 'm2' }] })), true);
    const imported = [{ id: 'x', source: 'import', refKey: 'k', importId: 'i', type: 'expense', amountPaise: 40000, date: '2026-11-05', categoryId: 'food' }];
    assert.equal(previewDiffers(a, await snap({ imported })), true);
  });

  test('a manual entry that got linked meanwhile (no longer offered) differs', async () => {
    const linked = [{ ...manual[0], refKey: 'from-another-import' }];
    assert.equal(previewDiffers(await snap({ manual }), await snap({ manual: linked })), true);
  });
});

describe('helpers', () => {
  test('defaultCategoryFor prefers Other / Income / Transfer by kind', () => {
    assert.equal(defaultCategoryFor('expense', CATS), 'other');
    assert.equal(defaultCategoryFor('income', CATS), 'inc');
    assert.equal(defaultCategoryFor('transfer', CATS), 'tr');
    assert.equal(defaultCategoryFor('income', [{ id: 'x', name: 'Pay', kind: 'income' }]), 'x');
    assert.equal(defaultCategoryFor('expense', []), null);
  });

  test('ruleFromRow uses merchant, else vpa, else the given text; transfer kind adds type', () => {
    assert.deepEqual(ruleFromRow({ merchant: 'ZOMATO', vpa: 'z@ok' }, 'food', undefined, CATS), { match: 'ZOMATO', categoryId: 'food' });
    assert.deepEqual(ruleFromRow({ merchant: null, vpa: 'z@ok' }, 'tr', 's', CATS), { match: 'z@ok', categoryId: 'tr', subcategoryId: 's', type: 'transfer' });
    assert.deepEqual(ruleFromRow({ merchant: null, vpa: null }, 'food', undefined, CATS, ' cred club '), { match: 'cred club', categoryId: 'food' });
    assert.equal(ruleFromRow({ merchant: null, vpa: null }, 'food', undefined, CATS), null);
  });

  test('fileKind sniffs bytes before the extension', () => {
    const b = (s) => new TextEncoder().encode(s);
    assert.equal(fileKind('a.bin', b('%PDF-1.7')), 'pdf');
    assert.equal(fileKind('a.csv', b('PK\x03\x04')), 'sheet');
    assert.equal(fileKind('a.xls', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), 'sheet');
    assert.equal(fileKind('stmt.CSV', b('Date,Details')), 'csv');
    // Edited by M6 (final review): a text-like .txt is now handed to SheetJS as text.
    assert.equal(fileKind('notes.txt', b('hello')), 'csv');
    assert.equal(fileKind('photo.jpg', b('hello')), null);
  });

  // M6: SBI "Excel" downloads are often HTML or tab-delimited text named .xls: let SheetJS try.
  test('fileKind routes text-like .xls, .xlsx, .tsv and .txt to the text reader', () => {
    const b = (s) => new TextEncoder().encode(s);
    assert.equal(fileKind('statement.xls', b('<html><table><tr><td>Date</td></tr></table></html>')), 'csv');
    assert.equal(fileKind('statement.XLS', b('Txn Date\tDescription\tDebit')), 'csv');
    assert.equal(fileKind('statement.xlsx', b('Date,Details')), 'csv');
    assert.equal(fileKind('statement.tsv', b('Date\tDetails')), 'csv');
  });

  test('hasTable: false when every sheet is empty', () => {
    assert.equal(hasTable([]), false);
    assert.equal(hasTable([[], [['', ' ']]]), false);
    assert.equal(hasTable([[], [['Date', 'Details']]]), true);
  });

  test('matrixWithMapping parses a headerless matrix; a missing balance column is allowed', () => {
    const matrix = [
      ['Statement for X', '', '', ''],
      ['01/11/2026', 'ZOMATO', '250.00', ''],
      ['02/11/2026', 'SALARY', '', '1000.00'],
    ];
    const r = matrixWithMapping(matrix, { date: 0, details: 1, debit: 2, credit: 3 });
    assert.equal(r.headerFound, true);
    assert.equal(r.rows.length, 2);
    assert.deepEqual(r.rows[0], { date: '01/11/2026', details: 'ZOMATO', debit: '250.00', credit: '', balance: '', ref: '', page: 1 });
    assert.equal(matrixWithMapping(matrix, { details: 1 }).rows.length, 0); // no date: nothing
  });

  test('parseSheets takes the first sheet that has a statement table', () => {
    const r = parseSheets([
      [['Summary'], ['nothing here']],
      [['Txn Date', 'Description', 'Debit', 'Credit', 'Balance'], ['01-11-2026', 'A', '1.00', '', '9.00']],
    ]);
    assert.equal(r.headerFound, true);
    assert.equal(r.sheet, 1);
    assert.equal(r.rows.length, 1);
    assert.equal(parseSheets([[['x']]]).headerFound, false);
  });
});
