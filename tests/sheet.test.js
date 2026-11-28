// CSV / XLSX reading through SheetJS (src/import/sheet.js), using the same pinned SheetJS
// build that scripts/vendor-sheetjs.mjs copies into vendor/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { matricesFromFile, SHEETJS_VERSION } from '../src/import/sheet.js';
import { parseSheets } from '../src/import/session.js';
import { normaliseRows } from '../src/import/normalise.js';

const enc = (s) => new TextEncoder().encode(s);

test('vendored version matches the npm devDependency', () => {
  assert.equal(XLSX.version, SHEETJS_VERSION);
});

test('CSV dates arrive intact as text (never locale-parsed into a US serial)', () => {
  const csv = '﻿Date,Details,Debit,Credit,Balance\n'
    + '01/11/2026,"UPI/DR/1/ZOMATO, BLR","1,250.00",,"10,000.00"\n'
    + '01-Nov-2026,₹ refund,,0099.50,"10,099.50"\n'
    + '13/11/2026,Y,250.5,,9849\n';
  const [m] = matricesFromFile(XLSX, enc(csv), 'csv');
  assert.deepEqual(m[0], ['Date', 'Details', 'Debit', 'Credit', 'Balance']);
  assert.deepEqual(m[1], ['01/11/2026', 'UPI/DR/1/ZOMATO, BLR', '1,250.00', '', '10,000.00']);
  assert.deepEqual(m[2], ['01-Nov-2026', '₹ refund', '', '0099.50', '10,099.50']);
  const { rows } = parseSheets([m]);
  const txns = normaliseRows(rows);
  assert.deepEqual(txns.map((t) => t.date), ['2026-11-01', '2026-11-01', '2026-11-13']);
  assert.deepEqual(txns.map((t) => t.amountPaise), [125000, 9950, 25050]);
  assert.ok(txns.every((t) => t.flags.length === 0), JSON.stringify(txns.map((t) => t.flags)));
});

test('XLSX date cells arrive as Excel serial numbers; text dates stay text', () => {
  const ws = XLSX.utils.aoa_to_sheet([
    ['Txn Date', 'Narration', 'Withdrawal', 'Deposit', 'Balance'],
    [new Date(Date.UTC(2026, 10, 1)), 'ZOMATO', 250, '', 9750],
    ['02/11/2026', 'SALARY', '', 1000.5, 10750.5],
  ], { cellDates: true });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Statement');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const [m] = matricesFromFile(XLSX, bytes, 'sheet');
  assert.equal(typeof m[1][0], 'number');
  assert.equal(m[2][0], '02/11/2026');
  const txns = normaliseRows(parseSheets([m]).rows);
  assert.deepEqual(txns.map((t) => t.date), ['2026-11-01', '2026-11-02']);
  assert.deepEqual(txns.map((t) => [t.type, t.amountPaise, t.balancePaise]), [['expense', 25000, 975000], ['income', 100050, 1075050]]);
});

test('every sheet of a workbook is returned, in order', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['cover']]), 'Cover');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Date', 'Details', 'Debit', 'Credit', 'Balance'], ['01-11-2026', 'A', '1.00', '', '9.00']]), 'Txns');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const ms = matricesFromFile(XLSX, bytes, 'sheet');
  assert.equal(ms.length, 2);
  assert.equal(parseSheets(ms).sheet, 1);
});
