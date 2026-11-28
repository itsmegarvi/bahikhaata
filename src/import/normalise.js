// Turns the parser's raw string rows into typed transactions. Pure; never drops a row.
// Flags on Txn.flags, in this order when several apply: 'bad-date', the amount flags
// ('bad-amount', 'no-amount', 'both-amounts', 'zero-amount'), then 'bad-balance'.
import { parseAmount } from '../money.js';
import { parseStatementDate } from '../dates.js';

/** @typedef {import('./types.js').RawRow} RawRow */
/** @typedef {import('./types.js').Txn} Txn */

const MONTH = '[A-Za-z]{3,}';
// Date-like prefixes, used to take the first date when a cell holds two (Txn Date then Value Date).
const DATE_PREFIX_RES = [
  /^\d{4}-\d{1,2}-\d{1,2}/,
  /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}/,
  /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2}(?!\d)/,
  new RegExp(`^\\d{1,2}[\\s-]${MONTH}[\\s-,]*\\d{4}`),
  new RegExp(`^\\d{1,2}[\\s-]${MONTH}[\\s-,]*\\d{2}(?!\\d)`),
  new RegExp(`^\\d{1,2}${MONTH}\\d{2,4}`),
  new RegExp(`^${MONTH}\\s+\\d{1,2},?\\s+\\d{4}`),
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// parseStatementDate is day-first with '/' '-' and 'dd Mon yyyy'; the table parser also passes through
// yyyy-mm-dd, dd.mm.yyyy, 01Nov2026 and 'Nov 1, 2026', so rewrite those into forms it accepts.
function parseOne(s) {
  const direct = parseStatementDate(s);
  if (direct) return direct;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return parseStatementDate(`${m[3]}-${m[2]}-${m[1]}`);
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(s);
  if (m) return parseStatementDate(`${m[1]}-${m[2]}-${m[3]}`);
  m = /^(\d{1,2})([A-Za-z]{3,})(\d{2}|\d{4})$/.exec(s);
  if (m) return parseStatementDate(`${m[1]} ${m[2]} ${m[3]}`);
  m = /^([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) {
    return parseStatementDate(`${m[2]} ${m[1]} ${m[3]}`);
  }
  return null;
}

// Excel serial (days since 1899-12-30, fraction ignored). undefined = not numeric; null = out of range.
function excelSerial(s) {
  const m = /^(\d+)(?:\.\d+)?$/.exec(s);
  if (!m) return undefined;
  const d = new Date(Date.UTC(1899, 11, 30) + Number(m[1]) * 86400000);
  const y = d.getUTCFullYear();
  if (y < 1990 || y > 2100) return null;
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** @returns {string|null} YYYY-MM-DD, or null when unparseable. */
function normaliseDate(raw) {
  const serial = excelSerial(raw);
  if (serial !== undefined) return serial;
  const whole = parseOne(raw);
  if (whole) return whole;
  for (const re of DATE_PREFIX_RES) {
    const m = re.exec(raw);
    if (m) {
      const r = parseOne(m[0]);
      if (r) return r;
    }
  }
  return null;
}

// parseAmount does not validate digit grouping, so check the integer part here:
// no commas, western (123,456) or Indian (1,23,456).
const GROUPING_OK = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})$/;

/** @returns {{paise:number, side:'dr'|'cr'|null}|null} null when unparseable or oddly grouped. */
function strictAmount(text) {
  const a = parseAmount(text);
  if (!a) return null;
  if (!Number.isSafeInteger(a.paise)) return null; // >= 2^53 paise cannot be exact
  return GROUPING_OK.test(/\d[\d,]*/.exec(text)[0]) ? a : null;
}

// Cells may be non-strings (XLSX numbers). Finite numbers become their string form; numbers above 2^53 are
// already inexact when they reach us (e.g. a long numeric ref), which nothing here can repair.
// null/undefined are empty. NaN, Infinity, booleans and objects are unreadable (UNREADABLE), so the caller
// flags the row instead of letting it look clean.
const UNREADABLE = Symbol('unreadable');
function read(v) {
  if (typeof v === 'string') return v.replace(/\s+/g, ' ').trim();
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return UNREADABLE;
}
const clean = (v) => {
  const t = read(v);
  return t === UNREADABLE ? '' : t;
};

/** @returns {'empty'|'bad'|{paise:number}} */
function cell(text) {
  if (text === UNREADABLE) return 'bad';
  if (text === '') return 'empty';
  const a = strictAmount(text);
  return a ? { paise: a.paise } : 'bad';
}

/**
 * Amount choice:
 * - both cells empty: amount 0, expense, 'no-amount'.
 * - a non-empty negative/bracketed/odd-grouped/unparseable cell: 'bad-amount' (counts as 0).
 * - both cells > 0: the larger wins (tie goes to debit), 'both-amounts'.
 * - else the single non-zero cell wins; with none non-zero but a valid zero cell, 'zero-amount'
 *   (type from that cell, debit first); with only bad cells, type from the first non-empty cell.
 */
function chooseAmount(debitText, creditText) {
  const d = cell(debitText);
  const c = cell(creditText);
  if (d === 'empty' && c === 'empty') return { type: 'expense', amountPaise: 0, flags: ['no-amount'] };
  const flags = [];
  if (d === 'bad' || c === 'bad') flags.push('bad-amount');
  const dv = typeof d === 'object' ? d.paise : 0;
  const cv = typeof c === 'object' ? c.paise : 0;
  if (dv > 0 && cv > 0) {
    flags.push('both-amounts');
    return cv > dv
      ? { type: 'income', amountPaise: cv, flags }
      : { type: 'expense', amountPaise: dv, flags };
  }
  if (dv > 0) return { type: 'expense', amountPaise: dv, flags };
  if (cv > 0) return { type: 'income', amountPaise: cv, flags };
  if (typeof d === 'object' || typeof c === 'object') flags.push('zero-amount');
  const type = typeof d === 'object' ? 'expense' : typeof c === 'object' ? 'income' : d !== 'empty' ? 'expense' : 'income';
  return { type, amountPaise: 0, flags };
}

// CR suffix or none: positive; DR suffix: negative (overdrawn). Empty/unparseable: null.
function chooseBalance(text) {
  if (text === UNREADABLE) return { balancePaise: null, bad: true };
  if (text === '') return { balancePaise: null, bad: false };
  const a = strictAmount(text);
  if (!a) return { balancePaise: null, bad: true };
  return { balancePaise: a.side === 'dr' ? -a.paise : a.paise, bad: false };
}

/**
 * @param {RawRow[]} rows
 * @returns {Txn[]}
 */
export function normaliseRows(rows) {
  return rows.map((r) => {
    const flags = [];
    const rawDate = clean(r.date);
    const date = read(r.date) === UNREADABLE ? null : normaliseDate(rawDate);
    if (date === null) flags.push('bad-date');
    const amt = chooseAmount(read(r.debit), read(r.credit));
    flags.push(...amt.flags);
    const bal = chooseBalance(read(r.balance));
    if (bal.bad) flags.push('bad-balance');
    const ref = clean(r.ref);
    return {
      date: date ?? rawDate,
      details: clean(r.details),
      type: amt.type,
      amountPaise: amt.amountPaise,
      balancePaise: bal.balancePaise,
      ref: ref === '' ? null : ref,
      flags,
    };
  });
}
