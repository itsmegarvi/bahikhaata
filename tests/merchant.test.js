import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractMerchant } from '../src/import/merchant.js';

const NONE = { merchant: null, vpa: null };

test('plain UPI debit: payee name and vpa', () => {
  assert.deepEqual(extractMerchant('UPI/DR/412345678901/SWIGGY/SBIN/swiggy@icici'), {
    merchant: 'SWIGGY',
    vpa: 'swiggy@icici',
  });
});

test('leading TO TRANSFER- and a trailing remark', () => {
  assert.deepEqual(
    extractMerchant('TO TRANSFER-UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl/Payment from Ph'),
    { merchant: 'ZOMATO', vpa: 'zomato@ybl' },
  );
});

test('leading BY TRANSFER- on a UPI credit', () => {
  assert.deepEqual(extractMerchant('BY TRANSFER-UPI/CR/412345678901/RAHUL/SBIN/rahul@oksbi'), {
    merchant: 'RAHUL',
    vpa: 'rahul@oksbi',
  });
});

test('payee name is trimmed and upper-cased; vpa lower-cased', () => {
  assert.deepEqual(extractMerchant('UPI/DR/412345678901/  Big  Bazaar /HDFC/BigBazaar@HDFCBANK'), {
    merchant: 'BIG BAZAAR',
    vpa: 'bigbazaar@hdfcbank',
  });
});

test('surrounding whitespace and lower-case prefix are tolerated', () => {
  assert.deepEqual(extractMerchant('  to transfer-upi/dr/412345678901/SWIGGY/SBIN/swiggy@icici  '), {
    merchant: 'SWIGGY',
    vpa: 'swiggy@icici',
  });
});

test('UPI shape without a vpa gives the merchant and a null vpa', () => {
  assert.deepEqual(extractMerchant('UPI/DR/412345678901/SWIGGY/SBIN'), { merchant: 'SWIGGY', vpa: null });
  assert.deepEqual(extractMerchant('UPI/DR/412345678901/SWIGGY'), { merchant: 'SWIGGY', vpa: null });
});

test('UPI shape with an empty payee segment gives a null merchant', () => {
  assert.deepEqual(extractMerchant('UPI/DR/412345678901/ /SBIN/x@ybl'), { merchant: null, vpa: 'x@ybl' });
});

test('non-UPI narrations are not guessed at', () => {
  for (const d of [
    'ATM WDL ATM SBI',
    'NEFT CR-HDFC0001234-ACME LTD-SALARY',
    'IMPS/P2A/412345678901/RAHUL/SBIN',
    'CASH DEPOSIT',
    'CARD PAYMENT 4111',
    'UPI/DR/1234/SHORTREF/SBIN/a@b', // reference is not 12 digits
  ]) {
    assert.deepEqual(extractMerchant(d), NONE, d);
  }
});

test('empty and garbage input never throws', () => {
  for (const d of ['', '   ', '////', 'UPI/', 'UPI/DR/', null, undefined, 42, {}, []]) {
    assert.deepEqual(extractMerchant(d), NONE, String(d));
  }
});
