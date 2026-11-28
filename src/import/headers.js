// Header-label and cell-text helpers for the statement table parser. Pure functions.

/** Recognised column ids. `valueDate` is recognised so it can be ignored (Txn Date wins). */
export const COLUMN_IDS = ['date', 'details', 'debit', 'credit', 'balance', 'ref'];

/** Label synonyms, already normalised (see normLabel). */
const SYNONYMS = {
  date: ['date', 'txn date', 'transaction date', 'tran date', 'trans date'],
  valueDate: ['value date', 'value dt'],
  details: ['details', 'description', 'narration', 'particulars', 'transaction details'],
  debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'dr', 'debit dr', 'withdrawal dr', 'debit amount', 'withdrawal amount'],
  credit: ['credit', 'credits', 'deposit', 'deposits', 'cr', 'credit cr', 'deposit cr', 'credit amount', 'deposit amount'],
  balance: ['balance', 'closing balance', 'balance inr'],
  ref: ['ref', 'ref no', 'ref no cheque no', 'ref cheque no', 'chq no', 'cheque no', 'chq ref no', 'reference', 'reference no'],
};
const LABEL_TO_ID = new Map(Object.entries(SYNONYMS).flatMap(([id, labels]) => labels.map((l) => [l, id])));

/** Lower case, punctuation to spaces, runs of spaces collapsed, trimmed. */
export const normLabel = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Column id for a header label, or null. 'valueDate' is returned for value-date labels. */
export const labelId = (text) => LABEL_TO_ID.get(normLabel(text)) ?? null;

/** Collapse whitespace and trim; anything that is not a string or number becomes ''. */
export const cleanText = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim() : '');

const MONTHS = new Set(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']);
const NUMERIC_DATE = /^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})$/;
const DAY_MONTH_YEAR = /^\d{1,2}[-/. ]?([a-z]{3,9})\.?[-/. ,]*\d{2,4}$/i;
const MONTH_DAY_YEAR = /^([a-z]{3,9})\.? \d{1,2},? \d{4}$/i;

/**
 * True when the whole text is a single date: dd-mm-yyyy, dd/mm/yy, dd.mm.yyyy, yyyy-mm-dd,
 * dd-Mon-yyyy, dd Mon yy, "01Nov2026", "Nov 1, 2026". Text with anything else in it
 * ("01-11-2026 to 30-11-2026", "Date: 30-11-2026") is not a date.
 */
export function isDateText(text) {
  const t = cleanText(text);
  if (NUMERIC_DATE.test(t)) return true;
  const m = DAY_MONTH_YEAR.exec(t) ?? MONTH_DAY_YEAR.exec(t);
  return Boolean(m && MONTHS.has(m[1].slice(0, 3).toLowerCase()));
}

/**
 * Pick the columns out of a list of header cells (left to right): the first cell for each id
 * wins; a value-date column stands in for the date only when there is no transaction date.
 * @param {(string | null)[]} ids column id per cell (null = unrecognised)
 * @returns {Partial<Record<string, number>>} id -> cell index
 */
export function pickColumns(ids) {
  /** @type {Record<string, number>} */
  const out = {};
  ids.forEach((id, i) => { if (id && !(id in out)) out[id] = i; });
  if (!('date' in out) && 'valueDate' in out) out.date = out.valueDate;
  delete out.valueDate;
  return out;
}

/** A header needs a date, a balance and at least one of debit/credit. */
export const isHeaderColumns = (cols) => 'date' in cols && 'balance' in cols && ('debit' in cols || 'credit' in cols);
