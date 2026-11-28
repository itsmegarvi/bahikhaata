// Writes synthetic statements for checking the Import tab by hand into tests/fixtures/out/
// (gitignored; serve the repo root and load them in the file picker). Every value is made up.
// Run: node tests/fixtures/make-import-fixtures.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { makeStatement } from './makeStatement.js';

const out = new URL('./out/', import.meta.url);
mkdirSync(out, { recursive: true });

// Opening balance 10,000.00. The last row (08-11, no ref) reappears on the next statement.
const ROWS = [
  { date: '01-11-2026', details: 'TO TRANSFER-UPI/DR/611111111111/ZOMATO LTD/YESB/zomato@ybl/food', debit: '250.00', balance: '9,750.00' },
  { date: '02-11-2026', details: 'BY TRANSFER-NEFT*ACME PAYROLL*SALARY NOV', ref: 'NEFT00987', credit: '50,000.00', balance: '59,750.00' },
  { date: '03-11-2026', details: 'TO TRANSFER-UPI/DR/622222222222/CRED CLUB/AXIS/cred.club@axisb/card bill', debit: '5,000.00', balance: '54,750.00' },
  { date: '04-11-2026', details: 'TO TRANSFER-UPI/DR/633333333333/SWIGGY/HDFC/swiggy@hdfcbank/order', debit: '412.50', balance: '54,337.50' },
  { date: '05-11-2026', details: 'ATM WDL SAMPLE NAGAR', ref: 'ATM5521', debit: '2,000.00', balance: '52,337.50' },
  { date: '06-11-2026', details: 'TO TRANSFER-UPI/DR/644444444444/BHARAT PETROLEUM/ICIC/bpcl@icici/fuel', debit: '600.00', balance: '51,737.50' },
  { date: '07-11-2026', details: 'BY TRANSFER-UPI/CR/655555555555/RAVI K/SBIN/ravi@oksbi/refund', credit: '150.00', balance: '51,887.50' },
  { date: '08-11-2026', details: 'TO TRANSFER-UPI/DR/666666666666/TEA STALL/PYTM/teastall@paytm/chai', debit: '20.00', balance: '51,867.50' },
];
// The next statement: starts on 08-11 with the same chai row (a duplicate with no bank ref on its
// first date), then new rows.
const NEXT = [
  ROWS[7],
  { date: '09-11-2026', details: 'TO TRANSFER-UPI/DR/677777777777/ZOMATO LTD/YESB/zomato@ybl/food', debit: '310.00', balance: '51,557.50' },
  { date: '10-11-2026', details: 'TO TRANSFER-UPI/DR/688888888888/BIG BASKET/HDFC/bigbasket@hdfc/grocery', debit: '1,245.00', balance: '50,312.50' },
];
// Without the bank's UPI ref digits the chai row has no ref column value either way.
const ORDER = ['date', 'details', 'ref', 'debit', 'credit', 'balance'];
const base = { columnOrder: ORDER, preamble: true, repeatHeader: true, wrapEvery: 38, footer: true };

const pdf = async (name, opts) => writeFileSync(new URL(name, out), (await makeStatement({ ...base, ...opts })).pdf);

await pdf('normal.pdf', { rows: ROWS });
await pdf('password.pdf', { rows: ROWS, password: 'fixture-pass' }); // made-up fixture password
await pdf('desc.pdf', { rows: [...ROWS].reverse() });
const corrupt = ROWS.map((r) => ({ ...r }));
corrupt[3].debit = '421.50'; // misread amount: the balance no longer adds up on this row
await pdf('corrupt.pdf', { rows: corrupt });
await pdf('next.pdf', { rows: NEXT });
// Unrecognised header labels: no table is found, so the mapping screen and diagnostic show.
await pdf('notable.pdf', { rows: ROWS, labels: { date: 'When', details: 'What', ref: 'Code', debit: 'Out', credit: 'In', balance: 'Left' } });

// Two Rs 250 debits a day apart: with one manual Rs 250 entry the merge offer is ambiguous.
await pdf('competing.pdf', { rows: [
  { date: '01-11-2026', details: 'TO TRANSFER-UPI/DR/691111111111/ZOMATO LTD/YESB/zomato@ybl/food', debit: '250.00', balance: '9,750.00' },
  { date: '02-11-2026', details: 'TO TRANSFER-UPI/DR/692222222222/SWIGGY/HDFC/swiggy@hdfcbank/order', debit: '250.00', balance: '9,500.00' },
] });

// CSV and XLSX exports of the same statement (the XLSX has real date cells).
const header = ['Txn Date', 'Description', 'Ref No./Cheque No.', 'Debit', 'Credit', 'Balance'];
const csvCell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = [header, ...ROWS.map((r) => [r.date.replace(/-/g, '/'), r.details, r.ref || '', r.debit || '', r.credit || '', r.balance])]
  .map((r) => r.map(csvCell).join(',')).join('\n');
writeFileSync(new URL('statement.csv', out), `Account Statement\nAccount Number,00000012345678\n\n${csv}\n`);
// The same statement where the bank worded the 06-11 narration differently: its key differs, so
// after normal.pdf it shows as a possible duplicate instead of being skipped.
const variant = csv.replace('TO TRANSFER-UPI/DR/644444444444/BHARAT PETROLEUM/ICIC/bpcl@icici/fuel', 'POS BPCL FUEL STATION');
writeFileSync(new URL('variant.csv', out), `${variant}\n`);

const num = (s) => (s ? Number(s.replace(/,/g, '')) : '');
const date = (s) => { const [d, m, y] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const ws = XLSX.utils.aoa_to_sheet([
  ['Account Statement'], [],
  header,
  ...ROWS.map((r) => [date(r.date), r.details, r.ref || '', num(r.debit), num(r.credit), num(r.balance)]),
], { cellDates: true });
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Statement');
writeFileSync(new URL('statement.xlsx', out), new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' })));

console.log('wrote fixtures to', out.pathname);
