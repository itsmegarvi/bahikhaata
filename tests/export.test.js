import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, toJson, formatPaise } from '../src/export.js';

const HEADER = 'date,type,amount,category,subcategory,merchant,note,visibility';
const cats = [{ id: 'c1', name: 'Food' }, { id: 'c2', name: 'Travel' }];
const subs = [{ id: 's1', categoryId: 'c1', name: 'Groceries' }];
const exp = (o) => ({ id: 'e1', type: 'expense', amountPaise: 25000, date: '2026-11-01', categoryId: 'c1', visibility: 'private', ...o });
const lines = (csv) => csv.split('\n');

test('header and a plain row; one trailing newline', () => {
  const csv = toCsv([exp({ subcategoryId: 's1', merchant: 'Shop', note: 'milk' })], cats, subs);
  assert.equal(csv, `${HEADER}\n2026-11-01,expense,250.00,Food,Groceries,Shop,milk,private\n`);
});

test('empty input is just the header plus newline', () => {
  assert.equal(toCsv([], cats, subs), `${HEADER}\n`);
});

test('amount formats from integer paise without float math', () => {
  assert.equal(formatPaise(25000), '250.00');
  assert.equal(formatPaise(5), '0.05');
  assert.equal(formatPaise(0), '0.00');
  assert.equal(formatPaise(123456789), '1234567.89');
  assert.equal(formatPaise(10), '0.10');
  assert.equal(formatPaise(9007199254740991), '90071992547409.91');
});

test('amount is never negative or prefixed', () => {
  const row = lines(toCsv([exp({ amountPaise: -1250 })], cats, subs))[1];
  assert.equal(row.split(',')[2], '12.50');
});

test('comma, quote and newline fields are quoted with doubled quotes', () => {
  const csv = toCsv([exp({ note: 'a, "b"', merchant: 'x\ny' })], cats, subs);
  assert.equal(csv, `${HEADER}\n2026-11-01,expense,250.00,Food,,"x\ny","a, ""b""",private\n`);
});

for (const [name, ch] of [['equals', '='], ['plus', '+'], ['minus', '-'], ['at', '@'], ['tab', '\t'], ['carriage return', '\r']]) {
  test(`R14: text starting with ${name} gets a single quote prefix in every text column`, () => {
    const v = `${ch}SUM(A1)`;
    const csv = toCsv([exp({ subcategoryId: 's1', merchant: v, note: v })], [{ id: 'c1', name: v }], [{ id: 's1', name: v }]);
    const body = csv.slice(HEADER.length + 1);
    const cell = `'${v}`;
    const q = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    assert.equal(body, `2026-11-01,expense,250.00,${q(cell)},${q(cell)},${q(cell)},${q(cell)},private\n`);
  });
}

test('R14: a leading character only matters at position 0', () => {
  const csv = toCsv([exp({ note: 'a=b-c', merchant: ' =x' })], cats, subs);
  assert.ok(csv.includes(', =x,a=b-c,'));
});

test('R14: leading dangerous char with comma is quoted after prefixing', () => {
  const csv = toCsv([exp({ note: '=1,2' })], cats, subs);
  assert.ok(csv.includes(`,"'=1,2",`));
});

test('deleted rows are omitted', () => {
  const csv = toCsv([exp({ id: 'a', deleted: true }), exp({ id: 'b' })], cats, subs);
  assert.equal(lines(csv).length, 3); // header, one row, trailing empty
});

test('unknown category and subcategory ids render empty', () => {
  const csv = toCsv([exp({ categoryId: 'zz', subcategoryId: 'nope' })], cats, subs);
  assert.ok(!csv.includes('undefined'));
  assert.equal(lines(csv)[1], '2026-11-01,expense,250.00,,,,,private');
});

test('rows sort by date ascending then id', () => {
  const csv = toCsv([
    exp({ id: 'b', date: '2026-11-02', note: 'n3' }),
    exp({ id: 'z', date: '2026-11-01', note: 'n2' }),
    exp({ id: 'a', date: '2026-11-01', note: 'n1' }),
  ], cats, subs);
  assert.deepEqual(lines(csv).slice(1, 4).map((l) => l.split(',')[6]), ['n1', 'n2', 'n3']);
});

test('toCsv does not mutate its input order', () => {
  const rows = [exp({ id: 'b', date: '2026-11-02' }), exp({ id: 'a' })];
  toCsv(rows, cats, subs);
  assert.equal(rows[0].id, 'b');
});

test('toJson is a pretty-printed array without deleted rows', () => {
  const out = toJson([exp({ id: 'a' }), exp({ id: 'b', deleted: true })]);
  const parsed = JSON.parse(out);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'a');
  assert.ok(out.includes('\n  '));
  assert.equal(toJson([]), '[]');
});
