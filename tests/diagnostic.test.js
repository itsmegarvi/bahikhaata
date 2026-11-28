import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStatement } from './fixtures/makeStatement.js';
import { layoutDiagnostic } from '../src/import/diagnostic.js';

const HEAD = 'Bahikhaata layout diagnostic (digits=9, letters=a, header labels kept)';
const it = (page, y, x, text, w) => (w === undefined ? { page, x, y, text } : { page, x, y, w, text });
const lines = (s) => s.split('\n');

const ROWS = [
  { date: '01-11-2026', details: 'UPI/DR/330112233445/ZOMATO ORDER/okaxis/zomato@axis', debit: '1,234.50', balance: '98,765.50', ref: 'TXN4455667788' },
  { date: '02-11-2026', details: 'NEFT-RAHUL SHARMA-SALARY', credit: '55,000.00', balance: '1,53,765.50', ref: 'NEFT998877' },
  { date: '03-11-2026', details: 'ATM WDL SAMPLE NAGAR', debit: '2,000.00', balance: '1,51,765.50' },
];

test('empty input gives header and a zero-count footer', () => {
  const out = layoutDiagnostic([]);
  assert.equal(lines(out).length, 2);
  assert.equal(lines(out)[0], HEAD);
  assert.match(lines(out)[1], /0 items/);
  assert.match(lines(out)[1], /0 pages/);
  assert.doesNotThrow(() => layoutDiagnostic(undefined));
});

test('items with empty text are skipped and not counted', () => {
  const out = layoutDiagnostic([it(1, 10, 5, ''), it(1, 10, 9, '   '), it(1, 10, 20, 'Date')]);
  assert.equal(lines(out).length, 3);
  assert.match(lines(out)[2], /1 items/);
  assert.equal(lines(out)[1], 'p1 y=10.0 | x=20.0 Date');
});

test('digits become 9, letters a, punctuation kept, coordinates rounded to one decimal', () => {
  const out = layoutDiagnostic([it(1, 100.26, 40.04, 'UPI/DR/330112233445/zomato@axis', 123.456), it(1, 100.26, 200, '1,234.50')]);
  assert.equal(lines(out)[1], 'p1 y=100.3 | x=40.0 w=123.5 aaa/aa/999999999999/aaaaaa@aaaa | x=200.0 9,999.99');
});

test('whole-item header labels are kept; narration containing a label is masked', () => {
  const out = layoutDiagnostic([
    it(1, 10, 10, 'Date'), it(1, 10, 60, 'Balance'),
    it(2, 10, 10, 'Balance transfer to RAHUL'), it(2, 10, 200, 'Date: 01-11-2026'),
  ]);
  assert.match(out, /x=10\.0 Date \| x=60\.0 Balance/);
  assert.match(out, /p2 y=10\.0 \| x=10\.0 aaaaaaa aaaaaaaa aa aaaaa \| x=200\.0 aaaa: 99-99-9999/);
  assert.ok(!out.includes('RAHUL'));
});

test('a label in different case and punctuation is kept as typed', () => {
  const out = layoutDiagnostic([it(1, 10, 10, 'REF NO./CHEQUE NO.'), it(1, 10, 90, '  txn   date ')]);
  assert.match(out, /x=10\.0 REF NO\.\/CHEQUE NO\./);
  assert.match(out, /x=90\.0 txn date/);
});

test('Unicode digits, full-width digits and non-Latin letters are masked', () => {
  const out = layoutDiagnostic([it(1, 1, 1, '١٢٣ ４５６ ①② ² राहुल Иван 山田 ÉCOLE ß')]);
  assert.equal(lines(out)[1], 'p1 y=1.0 | x=1.0 999 999 99 9 aaaaa aaaa aa aaaaa a');
  assert.ok(!/[^\x00-\x7f]/.test(out));
});

test('a label with a non-ASCII lookalike letter is masked (Kelvin sign)', () => {
  const out = layoutDiagnostic([it(1, 1, 1, 'Date'), it(1, 1, 50, 'BalanceK')]);
  assert.match(out, /x=1\.0 Date \|/);
  assert.match(out, /x=50\.0 aaaaaaaa$/m);
});

test('rows group by y and order top to bottom, left to right, pages in order', () => {
  const out = layoutDiagnostic([
    it(2, 20, 5, 'b2'), it(1, 50, 90, 'right'), it(1, 50.5, 10, 'left'), it(1, 20, 10, 'top'),
  ]);
  assert.deepEqual(lines(out).slice(1, -1), [
    'p1 y=20.0 | x=10.0 aaa',
    'p1 y=50.3 | x=10.0 aaaa | x=90.0 aaaaa',
    'p2 y=20.0 | x=5.0 a9',
  ]);
  assert.match(lines(out).at(-1), /4 items, 2 pages/);
});

test('fixture end to end: no raw data survives, only 9 as a digit outside coordinates', async () => {
  const { items } = await makeStatement({ columnOrder: ['date', 'details', 'debit', 'credit', 'balance', 'ref'], rows: ROWS, preamble: true, footer: true });
  const out = layoutDiagnostic(items);
  assert.ok(out.includes('Date') && out.includes('Balance'));
  const secrets = [...items.map((i) => i.text).filter((t) => /\d/.test(t)),
    'ZOMATO', 'RAHUL', 'SHARMA', 'zomato', 'MR TEST USER', '12 FAKE STREET', 'SAMPLE BRANCH', '00000012345678', '12345678', 'TEST0001234', 'SAMPLE NAGAR',
    ...ROWS.flatMap((r) => [r.date, r.details, r.debit, r.credit, r.balance, r.ref].filter(Boolean))];
  for (const s of secrets) assert.ok(!out.includes(s), `leaked: ${s}`);
  for (const d of ['1,234.50', '55,000.00', '01-11-2026', '3301122']) assert.ok(!out.includes(d));
  const body = out.split('\n').slice(1, -1).join('\n');
  const noCoords = body.replace(/\bp\d+ /g, '').replace(/\b[xyw]=\d+(\.\d)?/g, '');
  assert.ok(!/[0-8]/.test(noCoords), 'digit other than 9 outside coordinates');
  assert.ok(/9/.test(noCoords));
  assert.ok(!/[^\x00-\x7f]/.test(noCoords), 'non-ASCII character in output');
  // letters: only 'a' or letters of whole-item header labels
  const letters = noCoords.replace(/\b(Date|Details|Debit|Credit|Balance|Closing Balance|Ref No\.)(?=( :)?( \||$))/gm, '');
  assert.ok(!/[b-zA-Z]/.test(letters), 'unmasked letter');
});

test('enclosed and regional-indicator letters, tag characters, zero-width and lone surrogates become ?', () => {
  const body = (t) => lines(layoutDiagnostic([it(1, 1, 1, t)]))[1].replace('p1 y=1.0 | x=1.0 ', '');
  const enc = '\u24B6\u24D1\u{1F150}\u{1F1E6}\u{1F1E7}\u249C';
  assert.equal(body(enc), '??????');
  for (const ch of [...enc]) assert.ok(!layoutDiagnostic([it(1, 1, 1, enc)]).includes(ch));
  assert.equal(body('\u{E0041}\u{E0042}'), '??');
  assert.equal(body('a\u200Bb\u200D'), 'a?a?');
  assert.doesNotThrow(() => layoutDiagnostic([it(1, 1, 1, 'x\uD800y\uDC00')]));
  assert.equal(body('x\uD800y\uDC00'), 'a?a?');
  assert.equal(body('\u{E0041}\u{E0042}Date'), '??aaaa');
});

test('rupee sign and ASCII punctuation are kept', () => {
  const out = layoutDiagnostic([it(1, 1, 1, '\u20B9 / @ . , - : ( ) 5')]);
  assert.equal(lines(out)[1], 'p1 y=1.0 | x=1.0 \u20B9 / @ . , - : ( ) 9');
});

test('output is pure: input is not mutated and results repeat', () => {
  const input = [it(1, 5, 5, 'Date'), it(1, 5, 50, 'x9')];
  const copy = JSON.parse(JSON.stringify(input));
  assert.equal(layoutDiagnostic(input), layoutDiagnostic(input));
  assert.deepEqual(input, copy);
});
