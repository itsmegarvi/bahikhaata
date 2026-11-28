import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStatement } from './fixtures/makeStatement.js';
import { parseStatementItems, parseMatrix } from '../src/import/tableParser.js';

/** @typedef {import('../src/import/types.js').Item} Item */

const ROWS = [
  { date: '01-11-2026', details: 'UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici', debit: '450.00', balance: '9,550.00', ref: 'UPI412345678901' },
  { date: '02-11-2026', details: 'NEFT CR-TEST0001234-SAMPLE EMPLOYER PVT LTD', credit: '50,000.00', balance: '59,550.00', ref: 'N306261234567' },
  { date: '03-11-2026', details: 'ATM WDL ATM CASH 1234 SAMPLE NAGAR', debit: '2,000.00', balance: '57,550.00' },
  { date: '05-11-2026', details: 'UPI/CR/412345678902/TEST FRIEND/HDFC/friend@okhdfc', credit: '1,200.00', balance: '58,750.00', ref: 'UPI412345678902' },
  { date: '07-11-2026', details: 'UPI/DR/412345678903/ZOMATO/YESB/zomato@ybl', debit: '325.50', balance: '58,424.50', ref: 'UPI412345678903' },
  { date: '09-11-2026', details: 'UPI/DR/412345678904/BIGBASKET/ICIC/bigbasket@icici', debit: '1,875.00', balance: '56,549.50', ref: 'UPI412345678904' },
];

/** The RawRow a fixture row must come back as. */
const raw = (r, page = 1, details = r.details, withRef = true) => ({
  date: r.date, details, debit: r.debit ?? '', credit: r.credit ?? '', balance: r.balance,
  ref: withRef ? (r.ref ?? '') : '', page,
});
const expected = (rows, { pages = rows.map(() => 1), withRef = true } = {}) =>
  rows.map((r, i) => raw(r, pages[i], r.details, withRef));

const SPEC_ORDER = ['date', 'debit', 'credit', 'details', 'balance', 'ref'];
const ORDERS = [
  SPEC_ORDER,
  ['date', 'balance', 'details', 'debit', 'credit', 'ref'],
  ['ref', 'date', 'details', 'debit', 'credit', 'balance'],
];

function assertColumnOrder(columns, order) {
  assert.ok(columns, 'columns map returned');
  const ids = order.filter((id) => id in columns);
  assert.deepEqual(ids, order.filter((id) => id !== 'valueDate'), 'every recognised column is in the map');
  for (let i = 1; i < ids.length; i++) {
    assert.ok(columns[ids[i - 1]] < columns[ids[i]], `${ids[i - 1]} left of ${ids[i]}: ${JSON.stringify(columns)}`);
  }
}

// ---------------------------------------------------------------- brief: core behaviour

for (const columnOrder of ORDERS) {
  test(`column order ${columnOrder.join(',')}: all 6 rows with exact fields, preamble ignored`, async () => {
    const { items } = await makeStatement({ columnOrder, rows: ROWS, preamble: true });
    const res = parseStatementItems(items);
    assert.equal(res.headerFound, true);
    assert.deepEqual(res.rows, expected(ROWS));
    assertColumnOrder(res.columns, columnOrder);
  });
}

test('preamble text above the header (including a date-like Statement Period) produces no rows', async () => {
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS.slice(0, 2), preamble: true });
  assert.ok(items.some((i) => i.text === '01-11-2026 to 30-11-2026'), 'fixture has the date-like trap');
  const res = parseStatementItems(items);
  assert.deepEqual(res.rows, expected(ROWS.slice(0, 2)));
  for (const r of res.rows) assert.ok(!/Statement|Balance|Account/.test(r.details), r.details);
});

test('repeated header on page 2 produces no extra rows; page numbers are kept', async () => {
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS, preamble: true, repeatHeader: true, rowsPerPage: 3 });
  assert.equal(items.filter((i) => i.text === 'Balance').length, 2, 'fixture repeats the header');
  const res = parseStatementItems(items);
  assert.deepEqual(res.rows, expected(ROWS, { pages: [1, 1, 1, 2, 2, 2] }));
});

test('a narration wrapped over three lines is joined into one row with single spaces', async () => {
  const rows = [
    { date: '11-11-2026', details: 'UPI/DR/412345678905 PAYTM ELECTRICITY BILL BESCOM', debit: '1,450.00', balance: '55,099.50', ref: 'UPI412345678905' },
    { date: '12-11-2026', details: 'UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici', debit: '450.00', balance: '54,649.50' },
  ];
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows, preamble: true, wrapEvery: 20 });
  // three lines for each narration
  assert.ok(items.some((i) => i.text === 'UPI/DR/412345678905'));
  assert.ok(items.some((i) => i.text === 'PAYTM ELECTRICITY BI'));
  assert.ok(items.some((i) => i.text === 'LL BESCOM'));
  const res = parseStatementItems(items);
  assert.deepEqual(res.rows, [
    raw(rows[0], 1, 'UPI/DR/412345678905 PAYTM ELECTRICITY BI LL BESCOM'),
    raw(rows[1], 1, 'UPI/DR/412345678901/ SWIGGY/SBIN/swiggy@i cici'),
  ]);
});

test('no header found: headerFound false, no rows, no columns', async () => {
  // a table whose balance column is labelled with something that is not a balance synonym
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS, preamble: true, labels: { balance: 'Amount' } });
  assert.deepEqual(parseStatementItems(items), { rows: [], headerFound: false, columns: null });
  // preamble only, date-like text included
  const pre = items.filter((i) => i.y < items.find((j) => j.text === 'Amount').y);
  assert.deepEqual(parseStatementItems(pre), { rows: [], headerFound: false, columns: null });
});

const MATRIX_HEADER = ['Date', 'Details', 'Debit', 'Credit', 'Balance', 'Ref No.'];
const toMatrixRow = (r) => [r.date, r.details, r.debit ?? '', r.credit ?? '', r.balance, r.ref ?? ''];
const JUNK = [
  ['State Bank of India'],
  ['Account Name', 'MR TEST USER'],
  ['Statement Period', '01-11-2026 to 30-11-2026'],
  ['Closing Balance', '56,549.50'],
  ['', '', ''],
];

test('parseMatrix: same data after 5 junk preamble rows returns the same rows', async () => {
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS, preamble: true });
  const fromPdf = parseStatementItems(items).rows;
  const res = parseMatrix([...JUNK, MATRIX_HEADER, ...ROWS.map(toMatrixRow)]);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, fromPdf);
  assert.deepEqual(res.rows, expected(ROWS));
});

// ---------------------------------------------------------------- R17: synonyms, two date columns

test('R17: Txn Date + Value Date, Description, Ref No./Cheque No.; Txn Date wins as date', async () => {
  const rows = ROWS.map((r, i) => ({ ...r, valueDate: `${String(20 + i)}-11-2026` }));
  const labels = { date: 'Txn Date', details: 'Description', ref: 'Ref No./Cheque No.' };
  for (const columnOrder of [
    ['date', 'valueDate', 'details', 'ref', 'debit', 'credit', 'balance'],
    ['valueDate', 'date', 'details', 'ref', 'debit', 'credit', 'balance'],
  ]) {
    const { items } = await makeStatement({ columnOrder, rows, preamble: true, labels });
    const res = parseStatementItems(items);
    assert.equal(res.headerFound, true, columnOrder.join(','));
    assert.deepEqual(res.rows, expected(ROWS), columnOrder.join(','));
    assertColumnOrder(res.columns, columnOrder);
  }
});

test('R17: label synonyms are matched case-insensitively, ignoring punctuation and spacing', async () => {
  const variants = [
    { debit: 'Withdrawals', credit: 'Deposits', details: 'Narration', balance: 'Closing Balance' },
    { date: 'Transaction Date', debit: 'DR', credit: 'CR', details: 'Particulars', ref: 'Chq No' },
    { date: 'TXN  DATE', debit: 'WITHDRAWAL', credit: 'deposit', details: 'DESCRIPTION', balance: 'BALANCE', ref: 'cheque no.' },
    { date: 'Txn Date', debit: 'Debit', credit: 'Credit', details: 'Details', ref: 'Ref' },
    { ref: 'ref no' },
  ];
  for (const labels of variants) {
    const { items } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows: ROWS, preamble: true, labels });
    const res = parseStatementItems(items);
    assert.equal(res.headerFound, true, JSON.stringify(labels));
    assert.deepEqual(res.rows, expected(ROWS), JSON.stringify(labels));
  }
});

test('parseMatrix: R17 headers with two date columns and synonyms', () => {
  const header = ['Txn Date', 'Value Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'];
  const body = ROWS.map((r) => [r.date, '30-11-2026', r.details, r.ref ?? '', r.debit ?? '', r.credit ?? '', r.balance]);
  assert.deepEqual(parseMatrix([...JUNK, header, ...body]), { rows: expected(ROWS), headerFound: true });
  const header2 = ['Value Date', 'Transaction Date', 'Narration', 'Withdrawal (Dr)', 'Deposit (Cr)', 'Closing Balance'];
  const body2 = ROWS.map((r) => ['30-11-2026', r.date, r.details, r.debit ?? '', r.credit ?? '', r.balance]);
  assert.deepEqual(parseMatrix([header2, ...body2]), { rows: expected(ROWS, { withRef: false }), headerFound: true });
});

// ---------------------------------------------------------------- layout robustness

const BIG = [
  { date: '01-11-2026', details: 'NEFT CR-TEST0001234-SAMPLE EMPLOYER BONUS', credit: '10,00,000.00', balance: '10,09,550.00', ref: 'N306261234500' },
  { date: '02-11-2026', details: 'RTGS DR-TEST0009876-SAMPLE BUILDER', debit: '10,00,000.00', balance: '9,550.00', ref: 'R306261234501' },
  { date: '03-11-2026', details: 'UPI/DR/412345678906/CHAI/SBIN/chai@sbi', debit: '5.00', balance: '9,545.00' },
  { date: '04-11-2026', details: 'INTEREST CREDIT', credit: '0.99', balance: '9,545.99' },
];

test('right-aligned amounts land in their own column (amountAlign right)', async () => {
  for (const columnOrder of [
    ['date', 'details', 'debit', 'credit', 'balance', 'ref'],
    ['details', 'balance', 'debit', 'credit', 'date', 'ref'],
    ['date', 'credit', 'debit', 'balance', 'details'],
  ]) {
    for (const rows of [ROWS, BIG]) {
      const { items } = await makeStatement({ columnOrder, rows, preamble: true, amountAlign: 'right' });
      const res = parseStatementItems(items);
      assert.equal(res.headerFound, true);
      assert.deepEqual(res.rows, expected(rows, { withRef: columnOrder.includes('ref') }), columnOrder.join(','));
    }
  }
  // short right-aligned headers: the left edge of "10,00,000.00" in the DR column is nearer the
  // CR header's left edge than the DR header's, so only right-edge reasoning places it
  const { items } = await makeStatement({ columnOrder: ['date', 'details', 'credit', 'debit', 'balance', 'ref'], rows: BIG,
    preamble: true, amountAlign: 'right', labels: { credit: 'CR', debit: 'DR' } });
  const x = (text) => items.filter((i) => i.text === text).pop().x; // the last one: row 2's debit
  assert.ok(Math.abs(x('10,00,000.00') - x('CR')) < Math.abs(x('10,00,000.00') - x('DR')), 'fixture exercises the hard case');
  assert.deepEqual(parseStatementItems(items).rows, expected(BIG));
});

/** Replace the item with text `from` by `to` (one or more items). */
const replaceItem = (items, from, to) => items.flatMap((i) => (i.text === from ? to(i) : [i]));

test('a header label split across two vertically adjacent items in the same column', async () => {
  const columnOrder = ['date', 'details', 'ref', 'debit', 'credit', 'balance'];
  const { items } = await makeStatement({ columnOrder, rows: ROWS, preamble: true, repeatHeader: true, rowsPerPage: 3 });
  // "Ref No./" over "Cheque No." (the lower half alone is not a ref label)
  const refSplit = replaceItem(items, 'Ref No.', (i) => [{ ...i, text: 'Ref No./' }, { ...i, y: i.y + 8, text: 'Cheque No.' }]);
  let res = parseStatementItems(refSplit);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, expected(ROWS, { pages: [1, 1, 1, 2, 2, 2] }));
  // "Txn" over "Date": neither line alone is a header
  const dateSplit = replaceItem(items, 'Date', (i) => [{ ...i, text: 'Txn' }, { ...i, y: i.y + 8, text: 'Date' }]);
  res = parseStatementItems(dateSplit);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, expected(ROWS, { pages: [1, 1, 1, 2, 2, 2] }));
  // "Closing" over "Balance", and "Transaction" over "Details" (the upper half alone would mislabel the column)
  const both = replaceItem(
    replaceItem(items, 'Balance', (i) => [{ ...i, text: 'Closing' }, { ...i, y: i.y + 8, text: 'Balance' }]),
    'Details', (i) => [{ ...i, text: 'Transaction' }, { ...i, y: i.y + 8, text: 'Details' }],
  );
  res = parseStatementItems(both);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, expected(ROWS, { pages: [1, 1, 1, 2, 2, 2] }));
  // "Ref No./" and "Cheque No." side by side on the header line
  const sideBySide = replaceItem(items, 'Ref No.', (i) => [{ ...i, text: 'Ref No./' }, { ...i, x: i.x + 28, text: 'Cheque No.' }]);
  res = parseStatementItems(sideBySide);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, expected(ROWS, { pages: [1, 1, 1, 2, 2, 2] }));
});

test('footer lines after the last row never become rows or join the last narration', async () => {
  for (const columnOrder of [
    ['details', 'date', 'debit', 'credit', 'balance', 'ref'], // disclaimer starts in the details band
    ['date', 'debit', 'credit', 'balance', 'ref', 'details'], // "Page n of N" falls in the details band
    SPEC_ORDER,
  ]) {
    const { items } = await makeStatement({ columnOrder, rows: ROWS, preamble: true, footer: true, repeatHeader: true, rowsPerPage: 4 });
    const res = parseStatementItems(items);
    assert.deepEqual(res.rows, expected(ROWS, { pages: [1, 1, 1, 1, 2, 2] }), columnOrder.join(','));
  }
  // a lone footer line inside the details band, a page number and a "Page 1 of 1" well below the table
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS, preamble: true });
  const detailsX = items.find((i) => i.text === 'Details').x;
  const lastY = Math.max(...items.map((i) => i.y));
  const extra = [
    { page: 1, x: detailsX, y: lastY + 60, text: '**** END OF STATEMENT ****' },
    { page: 1, x: detailsX, y: lastY + 74, text: 'Please do not share your ATM, debit card PIN or OTP with anyone.' },
    { page: 1, x: 500, y: 800, text: 'Page 1 of 1' },
  ];
  assert.deepEqual(parseStatementItems([...items, ...extra]).rows, expected(ROWS));
  // right under the last row (one line pitch): a totals line spanning columns, or a bare page number
  const balanceX = items.find((i) => i.text === 'Balance').x;
  const totals = [{ page: 1, x: detailsX, y: lastY + 14, text: 'Closing Balance' }, { page: 1, x: balanceX, y: lastY + 14, text: '56,549.50' }];
  assert.deepEqual(parseStatementItems([...items, ...totals]).rows, expected(ROWS));
  const pageNo = [{ page: 1, x: detailsX + 80, y: lastY + 14, text: 'Page 1 of 1' }];
  assert.deepEqual(parseStatementItems([...items, ...pageNo]).rows, expected(ROWS));
});

test('wrapped narrations over a multi-page statement with repeated headers are never duplicated', async () => {
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS, preamble: true, repeatHeader: true, rowsPerPage: 5, wrapEvery: 24, footer: true });
  const res = parseStatementItems(items);
  const chunks = (s) => {
    const out = [];
    for (let i = 0; i < s.length; i += 24) { const c = s.slice(i, i + 24).trim(); if (c) out.push(c); }
    return out.join(' ');
  };
  // narrations take 2 or 3 lines, 5 lines per page: row 3's continuation and row 5's continuation
  // spill onto the next page, right under the repeated header, and still join their row
  assert.deepEqual(res.rows, ROWS.map((r, i) => raw(r, [1, 1, 1, 2, 2, 3][i], chunks(r.details))));
  const page2 = items.filter((i) => i.page === 2); // sorted by y, then x
  assert.equal(page2[0].text, 'Date', 'page 2 starts with the repeated header');
  assert.equal(page2.find((i) => i.y > page2[0].y).text, ROWS[2].details.slice(24).trim(), 'row 3 spills onto page 2');
  assert.equal(new Set(res.rows.map((r) => r.date)).size, ROWS.length);
});

test('ref column absent entirely: ref is empty and the map has no ref', async () => {
  const columnOrder = ['date', 'details', 'debit', 'credit', 'balance'];
  const { items } = await makeStatement({ columnOrder, rows: ROWS, preamble: true });
  const res = parseStatementItems(items);
  assert.deepEqual(res.rows, expected(ROWS, { withRef: false }));
  assert.equal('ref' in res.columns, false);
  assertColumnOrder(res.columns, columnOrder);
});

test('a row with neither debit nor credit is kept with empty strings', async () => {
  const rows = [ROWS[0], { date: '04-11-2026', details: 'BALANCE ENQUIRY', balance: '9,550.00' }, ROWS[2]];
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows, preamble: true });
  const res = parseStatementItems(items);
  assert.deepEqual(res.rows[1], { date: '04-11-2026', details: 'BALANCE ENQUIRY', debit: '', credit: '', balance: '9,550.00', ref: '', page: 1 });
  assert.deepEqual(res.rows, expected(rows));
});

test('only debit or only credit column in the header is enough', async () => {
  const debits = ROWS.filter((r) => r.debit);
  const { items } = await makeStatement({ columnOrder: ['date', 'details', 'debit', 'balance'], rows: debits, preamble: true });
  const res = parseStatementItems(items);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, expected(debits, { withRef: false }));
});

// ---------------------------------------------------------------- override

test('override: the derived column map reproduces the same rows', async () => {
  for (const [columnOrder, amountAlign] of [[SPEC_ORDER, 'left'], [ORDERS[2], 'right'], [['date', 'valueDate', 'details', 'ref', 'debit', 'credit', 'balance'], 'right']]) {
    const rows = BIG.map((r) => ({ ...r, valueDate: '30-11-2026' }));
    const { items } = await makeStatement({ columnOrder, rows, preamble: true, amountAlign, repeatHeader: true, rowsPerPage: 2, footer: true });
    const first = parseStatementItems(items);
    const again = parseStatementItems(items, first.columns);
    assert.deepEqual(again.rows, first.rows, columnOrder.join(','));
    assert.deepEqual(again.columns, first.columns);
    assert.equal(again.headerFound, false);
    assert.deepEqual(first.rows, expected(BIG, { pages: [1, 1, 2, 2] }));
  }
});

test('override on a headerless table: header search skipped, preamble above the first date row dropped', async () => {
  const columnOrder = ['date', 'details', 'ref', 'debit', 'credit', 'balance'];
  const { items } = await makeStatement({ columnOrder, rows: ROWS, preamble: true, labels: { balance: 'Amount' } });
  assert.equal(parseStatementItems(items).headerFound, false);
  // left edges of the column cells: margin 40, widths date 50, details 225, ref 65, debit 55, credit 55
  const override = { date: 40, details: 90, ref: 315, debit: 380, credit: 435, balance: 490 };
  const res = parseStatementItems(items, override);
  assert.deepEqual(res, { rows: expected(ROWS), headerFound: false, columns: override });
  // an override without ref leaves ref text out of every field
  const noRef = { date: 40, details: 90, debit: 380, credit: 435, balance: 490 };
  const res2 = parseStatementItems(items, noRef);
  assert.deepEqual(res2.rows, ROWS.map((r) => ({ ...raw(r), details: r.ref ? `${r.details} ${r.ref}` : r.details, ref: '' })));
});

// ---------------------------------------------------------------- degenerate input

test('degenerate input never throws', async () => {
  const none = { rows: [], headerFound: false, columns: null };
  assert.deepEqual(parseStatementItems([]), none);
  assert.deepEqual(parseStatementItems(undefined), none);
  assert.deepEqual(parseStatementItems(null), none);
  assert.deepEqual(parseStatementItems([{ page: 1, x: 40, y: 50, text: 'Date' }]), none);
  assert.deepEqual(parseStatementItems([{ page: 1, x: 40, y: 50, text: '01-11-2026' }]), none);
  const junk = [null, 7, 'Date', {}, { text: 42 }, { page: 1, x: NaN, y: 1, text: 'Balance' }, { page: 1, x: 1, y: 'a', text: 'Debit' },
    { page: 1, x: 1, y: 1, text: '' }, { page: 1, x: 1, y: 1, text: '   ' }, { page: 1, x: 1, y: 1 }];
  assert.deepEqual(parseStatementItems(junk), none);
  assert.deepEqual(parseStatementItems([], {}), { rows: [], headerFound: false, columns: {} });
  assert.deepEqual(parseStatementItems([{ page: 1, x: 40, y: 50, text: '01-11-2026' }], { details: 90 }).rows, []);
  // junk mixed into a real statement is ignored
  const { items } = await makeStatement({ columnOrder: SPEC_ORDER, rows: ROWS, preamble: true });
  assert.deepEqual(parseStatementItems([...junk, ...items]).rows, expected(ROWS));

  const noneM = { rows: [], headerFound: false };
  assert.deepEqual(parseMatrix([]), noneM);
  assert.deepEqual(parseMatrix(undefined), noneM);
  assert.deepEqual(parseMatrix([[]]), noneM);
  assert.deepEqual(parseMatrix([['Date']]), noneM);
  assert.deepEqual(parseMatrix([null, 'x', [null, undefined, 3]]), noneM);
  // R-review #3: a header with no rows under it is not a success
  assert.deepEqual(parseMatrix([MATRIX_HEADER]), noneM);
  assert.deepEqual(parseMatrix([MATRIX_HEADER, ['Total', '', '', '', '1,000.00', '']]), noneM);
});

test('parseMatrix: blank rows skipped, repeated header ignored, continuation rows join details, footer ignored', () => {
  const m = [
    ...JUNK,
    MATRIX_HEADER,
    toMatrixRow(ROWS[0]),
    ['', '', '', '', '', ''],
    [],
    toMatrixRow({ ...ROWS[1], details: 'NEFT CR-TEST0001234' }),
    ['', 'SAMPLE EMPLOYER PVT LTD', '', '', '', ''],
    MATRIX_HEADER,
    [...toMatrixRow(ROWS[2]), 'extra cell'],
    toMatrixRow(ROWS[3]).slice(0, 5), // ragged: no ref cell
    ['', '', '', '', 'Total', ''],
    ['This is a computer generated statement.'],
  ];
  assert.deepEqual(parseMatrix(m), {
    headerFound: true,
    rows: [raw(ROWS[0]), raw(ROWS[1], 1, 'NEFT CR-TEST0001234 SAMPLE EMPLOYER PVT LTD'), raw(ROWS[2]), raw(ROWS[3], 1, ROWS[3].details, false)],
  });
});

test('parseMatrix: numeric cells (XLSX) are stringified and trimmed', () => {
  const m = [MATRIX_HEADER, ['  01-11-2026 ', ' SWIGGY  ORDER ', 450, null, 9550, undefined]];
  assert.deepEqual(parseMatrix(m).rows, [{ date: '01-11-2026', details: 'SWIGGY ORDER', debit: '450', credit: '', balance: '9550', ref: '', page: 1 }]);
});

// ---------------------------------------------------------------- review fixes (probe regressions)

/** Rough Helvetica width, used by the probe layout below to place and size its items. */
function probeWidth(text, f) {
  let em = 0;
  for (const ch of text) {
    if (/[0-9]/.test(ch)) em += 0.556;
    else if (/[ .,:;'|!iljI]/.test(ch)) em += 0.278;
    else if (/[-/()frt]/.test(ch)) em += 0.333;
    else if (/[mwMW]/.test(ch)) em += 0.86;
    else if (/[A-Z]/.test(ch)) em += 0.68;
    else em += 0.53;
  }
  return em * f;
}

/**
 * The reviewer's SBI-like probe layout: Txn Date, Value Date, Description, Ref No./Cheque No.,
 * Debit, Credit, Balance; amounts right-aligned, headers aligned by `headerAlign`, rows 14 pt
 * apart, wrapped lines 10 pt apart. Items carry `w` unless `noWidth`.
 */
function probeLayout({ f = 7.5, headerAlign = 'left', rows, extra = [], refWrap = false, noWidth = false }) {
  const C = [['date', 40, 60, 'Txn Date'], ['vd', 100, 60, 'Value Date'], ['details', 160, 170, 'Description'],
    ['ref', 330, 80, 'Ref No./Cheque No.'], ['debit', 410, 60, 'Debit'], ['credit', 470, 60, 'Credit'], ['balance', 530, 60, 'Balance']];
  const AMT = new Set(['debit', 'credit', 'balance']);
  const items = [];
  const put = (x, y, text) => items.push({ page: 1, x, y, ...(noWidth ? {} : { w: probeWidth(text, f) }), text });
  let y = 100;
  for (const [id, x, cw, lab] of C) {
    const tw = probeWidth(lab, f);
    put(headerAlign === 'center' ? x + (cw - tw) / 2 : headerAlign === 'right' && AMT.has(id) ? x + cw - 2 - tw : x + 2, y, lab);
  }
  for (const r of rows) {
    y += 14;
    for (const [id, x, cw] of C) {
      const v = id === 'vd' ? r.date : r[id];
      if (!v) continue;
      put(AMT.has(id) ? x + cw - 2 - probeWidth(v, f) : x + 2, y + (r.jit?.[id] ?? 0), v);
    }
    for (const c of r.cont ?? []) {
      y += 10;
      put(162, y, c);
      if (refWrap && r.refc) put(332, y, r.refc);
    }
  }
  for (const e of extra) put(e.x, y + e.dy, e.text);
  return items;
}
const PROBE_ROWS = [
  { date: '01-11-2026', details: 'UPI/DR/1/SWIGGY', ref: 'TRANSFER TO', refc: '4897694162092', debit: '5.00', balance: '1,23,45,678.00', cont: ['swiggy@icici'] },
  { date: '01-11-2026', details: 'NEFT BIG', credit: '10,00,000.00', balance: '1,33,45,678.00' },
  { date: '02-11-2026', details: 'RTGS', debit: '10,00,000.00', balance: '1,23,45,678.00' },
  { date: '03-11-2026', details: 'X', credit: '0.99', balance: '5.00' },
  { date: '04-11-2026', details: '', balance: '' },
];
const probeExpected = ({ refWrap = false } = {}) => [
  { ...raw(PROBE_ROWS[0], 1, 'UPI/DR/1/SWIGGY swiggy@icici'), ref: refWrap ? 'TRANSFER TO 4897694162092' : 'TRANSFER TO' },
  ...PROBE_ROWS.slice(1).map((r) => raw(r)),
];

test('review #1: right-aligned amounts under left/centre/right headers, 6-11 pt (probe layout)', () => {
  for (const f of [6, 7, 8, 9, 10, 11]) {
    for (const headerAlign of ['left', 'right', 'center']) {
      const res = parseStatementItems(probeLayout({ f, headerAlign, rows: PROBE_ROWS }));
      assert.deepEqual(res.rows, probeExpected(), `f=${f} header ${headerAlign}`);
    }
  }
});

const MIXED = [
  { date: '01-11-2026', valueDate: '01-11-2026', details: 'NEFT CR BONUS', credit: '10,00,000.00', balance: '10,09,550.00', ref: 'N1' },
  { date: '02-11-2026', valueDate: '02-11-2026', details: 'RTGS DR BUILDER', debit: '10,00,000.00', balance: '9,550.00', ref: 'R1' },
  { date: '03-11-2026', valueDate: '03-11-2026', details: 'UPI CHAI', debit: '0.99', balance: '9,549.01' },
  { date: '04-11-2026', valueDate: '04-11-2026', details: 'INTEREST', credit: '0.99', balance: '9,550.00' },
  { date: '05-11-2026', valueDate: '05-11-2026', details: 'UPI SNACK', debit: '5.00', balance: '9,545.00' },
  { date: '06-11-2026', valueDate: '06-11-2026', details: 'CASH DEPOSIT', credit: '1,00,000.00', balance: '1,09,545.00' },
];

test('review #1: fixture with left/centre headers and right-aligned amounts at several font sizes', async () => {
  const labels = { date: 'Txn Date', details: 'Description', ref: 'Ref No./Cheque No.' };
  for (const fontSize of [6, 7, 8, 9, 11]) {
    for (const headerAlign of ['left', 'center', 'right']) {
      for (const columnOrder of [['date', 'valueDate', 'details', 'ref', 'debit', 'credit', 'balance'], ['date', 'details', 'credit', 'debit', 'balance', 'ref']]) {
        const { items } = await makeStatement({ columnOrder, rows: MIXED, preamble: true, amountAlign: 'right', headerAlign, fontSize, labels });
        assert.ok(items.every((i) => i.w > 0), 'fixture items carry widths');
        const res = parseStatementItems(items);
        const tag = `${fontSize}pt header ${headerAlign} ${columnOrder.join(',')}`;
        assert.equal(res.headerFound, true, tag);
        assert.deepEqual(res.rows, expected(MIXED), tag);
        // the derived map, passed back as an override, assigns the same way
        assert.deepEqual(parseStatementItems(items, res.columns).rows, res.rows, `override ${tag}`);
      }
    }
  }
});

test('review #2: a continuation line carrying both a narration tail and a ref tail keeps both', async () => {
  for (const f of [7, 9]) {
    const res = parseStatementItems(probeLayout({ f, rows: PROBE_ROWS, refWrap: true }));
    assert.deepEqual(res.rows, probeExpected({ refWrap: true }), `f=${f}`);
  }
  const rows = [
    { date: '01-11-2026', details: 'UPI/DR/412345678901 SWIGGY INSTAMART', debit: '450.00', balance: '9,550.00', ref: 'TRANSFER TO', refCont: '4897694162092' },
    ROWS[1],
  ];
  const { items } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows, preamble: true, wrapEvery: 20 });
  assert.deepEqual(parseStatementItems(items).rows, [
    { ...raw(rows[0], 1, 'UPI/DR/412345678901 SWIGGY INSTAMART'), ref: 'TRANSFER TO 4897694162092' },
    raw(ROWS[1], 1, 'NEFT CR-TEST0001234- SAMPLE EMPLOYER PVT LTD'),
  ]);
});

test('review #3: a summary line that reads like a header is skipped when no rows follow it', async () => {
  const rows = ROWS.slice(0, 3);
  const { items: base } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows, preamble: true });
  const hy = base.find((i) => i.text === 'Date').y;
  const py = hy - 60;
  const summary = [['Statement', 40], ['Date', 85], ['Opening', 150], ['Balance', 185], ['Total', 250], ['Debits', 275], ['Total', 330],
    ['Credits', 355], ['Closing', 420], ['Balance', 455]].map(([text, x]) => ({ page: 1, x, y: py, text }));
  const values = [['28-11-2026', 40], ['9,550.00', 150], ['2,450.00', 250], ['50,000.00', 330], ['1,09,550.00', 420]]
    .map(([text, x]) => ({ page: 1, x, y: py + 12, text }));
  const res = parseStatementItems([...base, ...summary, ...values]);
  assert.equal(res.headerFound, true);
  assert.deepEqual(res.rows, expected(rows));
  assert.equal(res.columns.date, base.find((i) => i.text === 'Date').x);
  // a header with nothing under it is not a success
  const headerOnly = base.filter((i) => i.y <= hy);
  assert.deepEqual(parseStatementItems(headerOnly), { rows: [], headerFound: false, columns: null });
  assert.deepEqual(parseStatementItems([...summary, ...values]), { rows: [], headerFound: false, columns: null });
});

test('review #4: +/-2 pt baseline jitter on header and data rows loses nothing', async () => {
  const rows = ROWS.slice(0, 3);
  const { items: base } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows });
  const at = (text) => base.find((i) => i.text === text);
  const shift = (items, moves) => items.map((i) => (i.text in moves && Math.abs(i.y - at(i.text).y) < 0.5 ? { ...i, y: i.y + moves[i.text] } : i));
  for (const moves of [
    { '450.00': 2, '9,550.00': -2 }, // the reviewer's probe
    { '450.00': -2, '9,550.00': 2, UPI412345678901: -2 },
    { Debit: 2, Balance: -2 }, // header
    { Debit: -2, Balance: 2, Date: -2 },
    { Debit: 2, Balance: -2, '450.00': 2, '9,550.00': -2, '50,000.00': -2, N306261234567: 2 },
  ]) {
    assert.deepEqual(parseStatementItems(shift(base, moves)).rows, expected(rows), JSON.stringify(moves));
  }
  // larger offsets that split a row: an amount-only fragment still attaches to the nearest row
  for (const moves of [{ '450.00': 4.5 }, { '9,550.00': -4.5 }, { '50,000.00': 5, '59,550.00': 5 }]) {
    assert.deepEqual(parseStatementItems(shift(base, moves)).rows, expected(rows), JSON.stringify(moves));
  }
  // probe layout jitter
  const jittered = PROBE_ROWS.map((r) => ({ ...r, jit: { debit: 2, balance: -1.5, ref: 2.5 } }));
  assert.deepEqual(parseStatementItems(probeLayout({ rows: jittered })).rows, probeExpected());
});

test('review #5: footers one and two line pitches under the last row are not joined; a real third wrap line is', async () => {
  const rows = [
    { date: '11-11-2026', details: 'UPI/DR/412345678905 PAYTM ELECTRICITY BILL BESCOM', debit: '1,450.00', balance: '55,099.50' },
    { date: '12-11-2026', details: 'UPI/DR/412345678906 AIRTEL POSTPAID MOBILE BILL OCT', debit: '599.00', balance: '54,500.50' },
  ];
  const want = [
    raw(rows[0], 1, 'UPI/DR/412345678905 PAYTM ELECTRICITY BI LL BESCOM'),
    raw(rows[1], 1, 'UPI/DR/412345678906 AIRTEL POSTPAID MOBI LE BILL OCT'),
  ];
  const footers = ['**This is a computer generated statement**', 'Closing balance carried forward', 'Statement Summary',
    'This is a system generated statement', 'Page 1 of 1', 'End of Statement'];
  // tight wraps (9 pt) under 14 pt rows: anything at row pitch or more under the last line is not a wrap
  const tight = await makeStatement({ columnOrder: SPEC_ORDER, rows, preamble: true, wrapEvery: 20, wrapPitch: 9 });
  assert.deepEqual(parseStatementItems(tight.items).rows, want, 'third wrap line of the last row joins');
  const detailsX = tight.items.find((i) => i.text === 'Details').x;
  const lastY = Math.max(...tight.items.map((i) => i.y));
  for (const text of footers) {
    for (const dy of [14, 28]) {
      const res = parseStatementItems([...tight.items, { page: 1, x: detailsX, y: lastY + dy, text }]);
      assert.deepEqual(res.rows, want, `${text} at +${dy}`);
    }
  }
  // wraps at the same pitch as rows: the obvious footers are recognised by their text
  const even = await makeStatement({ columnOrder: SPEC_ORDER, rows, preamble: true, wrapEvery: 20 });
  assert.deepEqual(parseStatementItems(even.items).rows, want);
  const lastY2 = Math.max(...even.items.map((i) => i.y));
  for (const text of footers.filter((t) => t !== 'Closing balance carried forward')) {
    for (const dy of [14, 28]) {
      const res = parseStatementItems([...even.items, { page: 1, x: detailsX, y: lastY2 + dy, text }]);
      assert.deepEqual(res.rows, want, `${text} at +${dy} (even pitch)`);
    }
  }
  // the reviewer's probe: a disclaimer one row pitch under a last row with an empty narration
  const res = parseStatementItems(probeLayout({ rows: PROBE_ROWS, extra: [{ x: 162, dy: 14, text: '**This is a computer generated statement**' }] }));
  assert.deepEqual(res.rows, probeExpected());
});

// ---------------------------------------------------------------- re-review: header chosen by evidence

const SUMMARY_WORDS = [['Statement', 40], ['Date', 85], ['Opening', 150], ['Balance', 185], ['Total', 250], ['Debits', 275],
  ['Total', 330], ['Credits', 355], ['Closing', 420], ['Balance', 455]];
const summaryAbove = (base, values) => {
  const py = base.find((i) => i.text === 'Date').y - 60;
  return [
    ...SUMMARY_WORDS.map(([text, x]) => ({ page: 1, x, y: py, text })),
    ...values.map(([text, x]) => ({ page: 1, x, y: py + 12, text })),
  ];
};

test('re-review #3: a summary whose values line has a date under "Date" does not beat the real header', async () => {
  const rows = ROWS.slice(0, 2);
  const { items: base } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows, preamble: true });
  const realDateX = base.find((i) => i.text === 'Date').x;
  for (const dateX of [85, 90, 100]) {
    const values = [['28-11-2026', dateX], ['9,550.00', 150], ['2,450.00', 250], ['50,000.00', 330], ['50,000.00', 420]];
    const res = parseStatementItems([...base, ...summaryAbove(base, values)]);
    assert.equal(res.headerFound, true);
    assert.deepEqual(res.rows, expected(rows), `summary date at x=${dateX}`);
    assert.equal(res.columns.date, realDateX);
  }
  // one real row against one plausible-looking summary row: still the real table
  const { items: one } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows: rows.slice(0, 1), preamble: true });
  const values = [['28-11-2026', 85], ['9,550.00', 150], ['2,450.00', 250], ['50,000.00', 330], ['50,000.00', 420]];
  assert.deepEqual(parseStatementItems([...one, ...summaryAbove(one, values)]).rows, expected(rows.slice(0, 1)));
  // the earlier word-by-word probe (values date at x=40) and no summary at all are unchanged
  assert.deepEqual(parseStatementItems([...base, ...summaryAbove(base, [['28-11-2026', 40], ['9,550.00', 150]])]).rows, expected(rows));
  assert.deepEqual(parseStatementItems(base).rows, expected(rows));
});

test('re-review #3: real header repeated on later pages (page 2 longer than page 1) under a fake summary header', async () => {
  const many = Array.from({ length: 80 }, (_, i) => ({
    date: `${String(1 + (i % 28)).padStart(2, '0')}-11-2026`, details: `UPI/DR/${4100000 + i}/MERCHANT ${i}`,
    debit: `${i + 1}.00`, balance: `${(100000 - i).toLocaleString('en-IN')}.00`, ref: `UPI${4100000 + i}`,
  }));
  const { items: base } = await makeStatement({ columnOrder: ['date', 'details', 'ref', 'debit', 'credit', 'balance'], rows: many, preamble: true, repeatHeader: true });
  const perPage = (p) => base.filter((i) => i.page === p && /^\d\d-11-2026$/.test(i.text)).length;
  assert.ok(perPage(2) > perPage(1), `page 2 (${perPage(2)}) holds more rows than page 1 (${perPage(1)})`);
  const pages = many.map((_, i) => (i < perPage(1) ? 1 : i < perPage(1) + perPage(2) ? 2 : 3));
  const values = [['28-11-2026', 85], ['9,550.00', 150], ['2,450.00', 250], ['50,000.00', 330], ['50,000.00', 420]];
  for (const items of [base, [...base, ...summaryAbove(base, values)]]) {
    const res = parseStatementItems(items);
    assert.equal(res.rows.length, many.length);
    assert.deepEqual(res.rows, expected(many, { pages }));
  }
});

test('re-review #3: parseMatrix picks the real header over a summary row with dates above it', () => {
  const summary = [['Date', 'Opening', 'Balance', 'Debit', 'Credit'], ['28-11-2026', '', '9,550.00', '2,450.00', '50,000.00']];
  const real = [MATRIX_HEADER, ...ROWS.map(toMatrixRow)];
  assert.deepEqual(parseMatrix([...summary, ...real]), { rows: expected(ROWS), headerFound: true });
  // one real row against one summary row
  assert.deepEqual(parseMatrix([...summary, MATRIX_HEADER, toMatrixRow(ROWS[0])]), { rows: expected(ROWS.slice(0, 1)), headerFound: true });
  // a real header repeated further down still adds no rows
  assert.deepEqual(parseMatrix([...summary, ...real, MATRIX_HEADER, toMatrixRow(ROWS[0])]), { rows: [...expected(ROWS), raw(ROWS[0])], headerFound: true });
});

// ---------------------------------------------------------------- re-review 2: repeated headers at other x offsets

const SBI6 = ['date', 'details', 'ref', 'debit', 'credit', 'balance'];
const manyRows = (n, from = 0) => Array.from({ length: n }, (_, k) => {
  const i = from + k;
  return { date: `${String(1 + (i % 28)).padStart(2, '0')}-11-2026`, details: `UPI/DR/${4100000 + i}/MERCHANT ${i}`,
    debit: `${i + 1}.00`, balance: `${(100000 - i).toLocaleString('en-IN')}.00`, ref: `UPI${4100000 + i}` };
});
/** Expected rows, each on the page where the fixture drew its ref. */
const expectedOnPages = (rows, items) => rows.map((r) => raw(r, items.find((i) => i.text === r.ref).page));
const HEADER_TEXTS = new Set(Object.values({ date: 'Date', details: 'Details', debit: 'Debit', credit: 'Credit', balance: 'Balance', ref: 'Ref No.' }));
const isHeaderItem = (items, i) => HEADER_TEXTS.has(i.text) && i.y === Math.min(...items.filter((j) => j.page === i.page).map((j) => j.y));
const shiftPages = (items, dx, { headerOnly = false, minPage = 2 } = {}) => items.map((i) => {
  if (i.page < minPage || (headerOnly && !isHeaderItem(items, i))) return i;
  return { ...i, x: i.x + (typeof dx === 'function' ? dx(i.page) : dx) };
});

test('re-review 2: pages 2+ shifted right (header and data) keep every page-1 row', async () => {
  const rows = manyRows(80);
  const { items } = await makeStatement({ columnOrder: SBI6, rows, preamble: true, repeatHeader: true, rowsPerPage: 20 });
  for (const dx of [5, 8, 12]) {
    const res = parseStatementItems(shiftPages(items, dx));
    assert.equal(res.rows.length, 80, `shift ${dx}`);
    assert.deepEqual(res.rows, expectedOnPages(rows, items), `shift ${dx}`);
  }
});

test('re-review 2: a longer page 1 (40 rows) and shorter shifted later pages (25 rows)', async () => {
  const first = manyRows(40);
  const rest = manyRows(50, 40);
  const { items: a } = await makeStatement({ columnOrder: SBI6, rows: first });
  const { items: b } = await makeStatement({ columnOrder: SBI6, rows: rest, repeatHeader: true, rowsPerPage: 25 });
  const base = [...a, ...b.map((i) => ({ ...i, page: i.page + 1 }))];
  for (const dx of [5, 8]) {
    const res = parseStatementItems(shiftPages(base, dx));
    assert.deepEqual(res.rows, [...first.map((r) => raw(r, 1)), ...rest.map((r, k) => raw(r, k < 25 ? 2 : 3))], `shift ${dx}`);
  }
});

test('re-review 2: header labels alone shifted on pages 2+, data in place', async () => {
  const rows = manyRows(80);
  const { items } = await makeStatement({ columnOrder: SBI6, rows, preamble: true, repeatHeader: true, rowsPerPage: 20 });
  for (const dx of [6, 15]) {
    const res = parseStatementItems(shiftPages(items, dx, { headerOnly: true }));
    assert.deepEqual(res.rows, expectedOnPages(rows, items), `header shift ${dx}`);
  }
});

test('re-review 2: 500 rows over 10 pages with a per-page shift return exactly 500 unique rows', async () => {
  const rows = manyRows(500);
  const { items } = await makeStatement({ columnOrder: SBI6, rows, preamble: true, repeatHeader: true }); // pages as full as they fit
  assert.equal(Math.max(...items.map((i) => i.page)), 10);
  const res = parseStatementItems(shiftPages(items, (p) => p * 5));
  assert.equal(res.rows.length, 500);
  assert.equal(new Set(res.rows.map((r) => r.ref)).size, 500);
  assert.deepEqual(res.rows, expectedOnPages(rows, items));
});
