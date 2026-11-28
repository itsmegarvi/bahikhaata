import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, formatRupees } from '../src/money.js';

test('parseAmount handles Indian grouping', () => {
  assert.deepEqual(parseAmount('1,23,456.78'), { paise: 12345678, side: null });
});
test('parseAmount handles Rs. prefix and no decimals', () => {
  assert.equal(parseAmount('Rs. 250').paise, 25000);
});
test('parseAmount reads CR/Dr suffix', () => {
  assert.deepEqual(parseAmount('1,234.56 CR'), { paise: 123456, side: 'cr' });
  assert.deepEqual(parseAmount('12.5 Dr'), { paise: 1250, side: 'dr' });
});
test('parseAmount returns null for junk', () => {
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('abc'), null);
});
test('parseAmount avoids float error', () => {
  assert.equal(parseAmount('0.29').paise, 29);
  assert.equal(parseAmount('1.10').paise, 110);
});
test('formatRupees groups en-IN', () => {
  assert.equal(formatRupees(12345678), '₹1,23,456.78');
  assert.equal(formatRupees(5), '₹0.05');
});
