import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { makeStatement } from './fixtures/makeStatement.js';
import { extractItems, PdfPasswordError, PDFJS_VERSION } from '../src/import/pdfItems.js';

const ROWS = [
  { date: '01-11-2026', details: 'UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici', debit: '450.00', balance: '9,550.00', ref: 'UPI412345678901' },
  { date: '02-11-2026', details: 'NEFT CR-TEST0001234-SAMPLE EMPLOYER PVT LTD', credit: '50,000.00', balance: '59,550.00', ref: 'N306261234567' },
  { date: '03-11-2026', details: 'ATM WDL ATM CASH 1234 SAMPLE NAGAR', debit: '2,000.00', balance: '57,550.00' },
  { date: '05-11-2026', details: 'UPI/CR/412345678902/TEST FRIEND/HDFC/friend@okhdfc', credit: '1,200.00', balance: '58,750.00', ref: 'UPI412345678902' },
  { date: '07-11-2026', details: 'UPI/DR/412345678903/ZOMATO/YESB/zomato@ybl', debit: '325.50', balance: '58,424.50', ref: 'UPI412345678903' },
  { date: '09-11-2026', details: 'UPI/DR/412345678904/BIGBASKET/ICIC/bigbasket@icici', debit: '1,875.00', balance: '56,549.50', ref: 'UPI412345678904' },
];
const ALL = ['date', 'details', 'ref', 'debit', 'credit', 'balance'];
const TOL = 0.5;

const toBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const noPassword = async () => assert.fail('getPassword must not be called for an unencrypted PDF');
const extract = (pdf, getPassword = noPassword) => extractItems(toBuffer(pdf), getPassword, pdfjs);

function assertItemsMatch(actual, expected) {
  assert.equal(actual.length, expected.length, `item count: got ${actual.map((i) => i.text).join(' | ')}`);
  expected.forEach((e, i) => {
    const a = actual[i];
    assert.equal(a.text, e.text, `item ${i} text`);
    assert.equal(a.page, e.page, `item ${i} (${e.text}) page`);
    assert.ok(Math.abs(a.x - e.x) <= TOL, `item ${i} (${e.text}) x: ${a.x} vs ${e.x}`);
    assert.ok(Math.abs(a.y - e.y) <= TOL, `item ${i} (${e.text}) y: ${a.y} vs ${e.y}`);
    assert.ok(Math.abs(a.w - e.w) <= TOL, `item ${i} (${e.text}) w: ${a.w} vs ${e.w}`);
  });
}

test('two-page statement with preamble: dates extracted, y grows down the page', async () => {
  const { pdf, items: expected } = await makeStatement({ columnOrder: ALL, rows: ROWS, preamble: true, repeatHeader: true, rowsPerPage: 3 });
  const items = await extract(pdf);
  assert.ok(items.some((i) => i.text === 'Account Summary' && i.page === 1));
  assert.ok(items.some((i) => i.text === 'Account Details' && i.page === 1));
  assert.deepEqual([...new Set(items.map((i) => i.page))], [1, 2]);
  for (const r of ROWS) assert.ok(items.some((i) => i.text === r.date), `missing ${r.date}`);

  const y = (text, page = 1) => items.find((i) => i.text === text && i.page === page).y;
  assert.ok(y('Account Details') < y('Account Summary'));
  assert.ok(y('Account Summary') < y('Date'));
  assert.ok(y('Date') < y('01-11-2026'));
  assert.ok(y('01-11-2026') < y('02-11-2026'));
  assert.ok(y('02-11-2026') < y('03-11-2026'));
  // repeated header on page 2, above that page's first row
  assert.ok(y('Date', 2) < y('05-11-2026', 2));
  assert.ok(y('05-11-2026', 2) < y('07-11-2026', 2));
  assertItemsMatch(items, expected);
});

const ORDERS = [
  ['date', 'details', 'ref', 'debit', 'credit', 'balance'],
  ['date', 'debit', 'credit', 'balance', 'details'],
  ['details', 'balance', 'date', 'credit', 'debit', 'ref'],
];
for (const columnOrder of ORDERS) {
  test(`column order ${columnOrder.join(',')} generates and extracts the expected items`, async () => {
    const { pdf, items: expected } = await makeStatement({ columnOrder, rows: ROWS, preamble: true });
    const items = await extract(pdf);
    assertItemsMatch(items, expected);

    // headers left to right in the requested order
    const labels = { date: 'Date', details: 'Details', debit: 'Debit', credit: 'Credit', balance: 'Balance', ref: 'Ref No.' };
    const headers = columnOrder.map((id) => items.find((i) => i.text === labels[id]));
    for (let k = 1; k < headers.length; k++) assert.ok(headers[k - 1].x < headers[k].x, `${headers[k - 1].text} left of ${headers[k].text}`);
    // every cell sits at its column's x (left aligned), within tolerance
    const colX = Object.fromEntries(columnOrder.map((id, k) => [id, headers[k].x]));
    for (const r of ROWS) {
      for (const id of columnOrder) {
        if (!r[id]) continue;
        const cell = items.find((i) => i.text === r[id] && i.y > headers[0].y); // below the preamble
        assert.ok(cell, `missing cell ${r[id]}`);
        assert.ok(Math.abs(cell.x - colX[id]) <= 1, `${id} cell ${r[id]} x ${cell.x} vs header ${colX[id]}`);
      }
    }
  });
}

test('wrapped narrations become continuation lines with only a details cell', async () => {
  const { pdf, items: expected } = await makeStatement({ columnOrder: ALL, rows: ROWS, wrapEvery: 20 });
  const items = await extract(pdf);
  assertItemsMatch(items, expected);
  const first = items.find((i) => i.text === 'UPI/DR/412345678901/');
  const cont = items.find((i) => i.text === 'SWIGGY/SBIN/swiggy@i');
  assert.ok(first && cont && items.some((i) => i.text === 'cici'));
  assert.ok(Math.abs(first.x - cont.x) <= TOL && cont.y > first.y);
  assert.deepEqual(items.filter((i) => Math.abs(i.y - cont.y) <= TOL && i.page === cont.page).map((i) => i.text), ['SWIGGY/SBIN/swiggy@i']);
  assert.ok(items.find((i) => i.text === '02-11-2026').y > items.find((i) => i.text === 'cici').y);
});

test('without repeatHeader, later pages start straight with rows', async () => {
  const { pdf, items: expected } = await makeStatement({ columnOrder: ALL, rows: ROWS, rowsPerPage: 4, wrapEvery: 30 });
  const items = await extract(pdf);
  assertItemsMatch(items, expected);
  const page2 = items.filter((i) => i.page === 2);
  assert.ok(page2.length > 0 && !page2.some((i) => i.text === 'Date'));
  assert.equal(items.filter((i) => i.text === 'Date').length, 1);
});

test('right-aligned amounts and custom labels still match the expected items', async () => {
  const { pdf, items: expected } = await makeStatement({
    columnOrder: ['date', 'details', 'debit', 'credit', 'balance'], rows: ROWS, amountAlign: 'right',
    labels: { debit: 'Withdrawal', credit: 'Deposit', details: 'Narration' }, footer: true,
  });
  const items = await extract(pdf);
  assertItemsMatch(items, expected);
  assert.ok(items.some((i) => i.text === 'Withdrawal') && items.some((i) => i.text === 'Page 1 of 1'));
});

test('a cell too wide for its column is rejected rather than overlapping the next column', async () => {
  await assert.rejects(makeStatement({ columnOrder: ALL, rows: [{ ...ROWS[0], details: 'X'.repeat(80) }] }), /wrapEvery/);
});

test('the caller\'s ArrayBuffer is left intact', async () => {
  const { pdf } = await makeStatement({ columnOrder: ALL, rows: ROWS });
  const buf = toBuffer(pdf);
  await extractItems(buf, noPassword, pdfjs);
  assert.equal(buf.byteLength, pdf.byteLength);
});

test('an encrypted PDF opens with the right password', async () => {
  const { pdf, items: expected } = await makeStatement({ columnOrder: ALL, rows: ROWS, preamble: true, password: 'Fake#Pass1' });
  let calls = 0;
  const items = await extract(pdf, async () => { calls++; return 'Fake#Pass1'; });
  assert.equal(calls, 1);
  assertItemsMatch(items, expected);
});

test('a wrong password throws PdfPasswordError after at most 3 tries, without the password in the message', async () => {
  const { pdf } = await makeStatement({ columnOrder: ALL, rows: ROWS, password: 'Fake#Pass1' });
  let calls = 0;
  const err = await extract(pdf, async () => { calls++; return 'Wrong#Guess9'; }).then(() => null, (e) => e);
  assert.ok(err instanceof PdfPasswordError, String(err));
  assert.ok(err instanceof Error);
  assert.equal(err.reason, 'incorrect');
  assert.equal(calls, 3);
  for (const s of ['Wrong#Guess9', 'Fake#Pass1']) {
    assert.ok(!err.message.includes(s) && !String(err.stack).includes(s), 'password leaked into error');
  }
});

test('cancelling the password prompt (null) throws PdfPasswordError after one call', async () => {
  const { pdf } = await makeStatement({ columnOrder: ALL, rows: ROWS, password: 'Fake#Pass1' });
  let calls = 0;
  const err = await extract(pdf, async () => { calls++; return null; }).then(() => null, (e) => e);
  assert.ok(err instanceof PdfPasswordError, String(err));
  assert.equal(err.reason, 'cancelled');
  assert.equal(calls, 1);
});

test('a right password on the second try succeeds', async () => {
  const { pdf } = await makeStatement({ columnOrder: ALL, rows: ROWS, password: 'Fake#Pass1' });
  const answers = ['nope', 'Fake#Pass1'];
  const items = await extract(pdf, async () => answers.shift());
  assert.equal(answers.length, 0);
  assert.ok(items.some((i) => i.text === '01-11-2026'));
});

test('vendored pdf.js matches the pinned version and is precached by the service worker', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(PDFJS_VERSION, pkg.devDependencies['pdfjs-dist']);
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = `vendor/pdfjs/${PDFJS_VERSION}/${f}`;
    assert.ok(sw.includes(`'${path}'`), `sw.js precaches ${path}`);
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} exists`);
  }
  assert.ok(sw.includes("'src/import/pdfItems.js'"));
});
