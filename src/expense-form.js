// Pure conversion between the Add/Edit form and an expense (no DOM, tested with node --test).
import { parseAmount } from './money.js';

const MAX_PAISE = 1e12; // ₹1,000 crore: anything above is a typo
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isRealDate(s) {
  const m = DATE_RE.exec(s || '');
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

function amountError(text) {
  if (!String(text ?? '').trim()) return { error: 'Enter an amount.' };
  const parsed = parseAmount(String(text));
  // A CR/DR suffix means nothing when typing an amount by hand.
  if (!parsed || parsed.side) return { error: 'Enter an amount in rupees, like 250 or 99.50.' };
  if (parsed.paise <= 0) return { error: 'Amount must be more than zero.' };
  if (!Number.isSafeInteger(parsed.paise) || parsed.paise > MAX_PAISE) return { error: 'That amount is too large.' };
  return { paise: parsed.paise };
}

/**
 * @typedef {Object} FormValues
 * @property {string} amount what the user typed, in rupees
 * @property {string|null} categoryId
 * @property {'expense'|'income'|'transfer'} [categoryKind] the picked category's kind
 * @property {string|null} subcategoryId
 * @property {string} date YYYY-MM-DD
 * @property {string} note
 * @property {string} merchant
 * @property {boolean} shared
 */

/**
 * Validate the form and build the ExpenseInput for addExpense, or (forUpdate) the patch for
 * updateExpense, where a blank optional field is null so it gets cleared.
 * @param {FormValues} v
 * @returns {{ok: true, input: object} | {ok: false, errors: {amount?: string, category?: string, date?: string}}}
 */
export function expenseFormToInput(v, { forUpdate = false } = {}) {
  const errors = {};
  const amount = amountError(v.amount);
  if (amount.error) errors.amount = amount.error;
  if (!v.categoryId) errors.category = 'Pick a category.';
  if (!isRealDate(v.date)) errors.date = 'Pick a date.';
  if (Object.keys(errors).length) return { ok: false, errors };

  const input = {
    type: v.categoryKind || 'expense',
    amountPaise: amount.paise,
    date: v.date,
    categoryId: v.categoryId,
  };
  const optional = {
    subcategoryId: v.subcategoryId || '',
    merchant: String(v.merchant ?? '').trim(),
    note: String(v.note ?? '').trim(),
  };
  for (const [k, val] of Object.entries(optional)) {
    if (val) input[k] = val;
    else if (forUpdate) input[k] = null;
  }
  input.visibility = v.shared ? 'shared' : 'private';
  return { ok: true, input };
}

/** Form values for editing a stored expense. @returns {Omit<FormValues, 'categoryKind'>} */
export function expenseToFormValues(row) {
  const p = row.amountPaise;
  const frac = p % 100;
  return {
    amount: `${Math.floor(p / 100)}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`,
    categoryId: row.categoryId || null,
    subcategoryId: row.subcategoryId || null,
    date: row.date,
    note: row.note || '',
    merchant: row.merchant || '',
    shared: row.visibility === 'shared',
  };
}
