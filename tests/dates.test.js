import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatementDate, todayLocal, periodRange, shiftPeriod } from '../src/dates.js';

test('parseStatementDate is day-first across formats', () => {
  for (const s of ['01/02/2025', '1 Feb 2025', '01-Feb-2025', '01-02-25']) {
    assert.equal(parseStatementDate(s), '2025-02-01', s);
  }
});
test('parseStatementDate rejects invalid dates', () => {
  assert.equal(parseStatementDate('31/13/2025'), null);
  assert.equal(parseStatementDate('30/02/2025'), null);
  assert.equal(parseStatementDate('junk'), null);
});
test('todayLocal uses local date parts', () => {
  assert.equal(todayLocal(new Date(2025, 0, 5, 23, 59)), '2025-01-05');
  assert.equal(todayLocal(new Date(2025, 0, 5, 0, 1)), '2025-01-05');
});
test('periodRange week runs Monday to Sunday', () => {
  assert.deepEqual(periodRange('week', '2025-02-02'), { start: '2025-01-27', end: '2025-02-02' });
  assert.deepEqual(periodRange('week', '2025-01-27'), { start: '2025-01-27', end: '2025-02-02' });
});
test('periodRange month and year', () => {
  assert.deepEqual(periodRange('month', '2025-02-15'), { start: '2025-02-01', end: '2025-02-28' });
  assert.deepEqual(periodRange('year', '2025-06-01'), { start: '2025-01-01', end: '2025-12-31' });
});
test('shiftPeriod clamps month ends and shifts weeks/years', () => {
  assert.equal(shiftPeriod('month', '2025-01-31', 1), '2025-02-28');
  assert.equal(shiftPeriod('month', '2025-01-15', -1), '2024-12-15');
  assert.equal(shiftPeriod('week', '2025-02-02', 1), '2025-02-09');
  assert.equal(shiftPeriod('year', '2024-02-29', 1), '2025-02-28');
});
