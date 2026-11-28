// Pure aggregation over expense rows. Money is integer paise; dates are local 'YYYY-MM-DD'
// strings (compared as strings, never through Date/UTC). Every function ignores tombstones
// (deleted: true) and transfers. Income counts only in totals().incomePaise and is never
// netted against spending or shown in the category views.
import { periodRange, shiftPeriod } from './dates.js';

const DAY_MS = 86400000;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const live = (x) => !x.deleted && x.type !== 'transfer';
const isIncome = (x) => x.type === 'income';
const inRange = (x, r) => x.date >= r.start && x.date <= r.end;
/** Live spending rows (anything that is not income, transfer or deleted) in the range. */
const spending = (rows, r) => rows.filter((x) => live(x) && !isIncome(x) && inRange(x, r));

const dayNumber = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / DAY_MS;
};
const daysInclusive = (start, end) => dayNumber(end) - dayNumber(start) + 1;
const dayOfMonthLabel = (iso) => `${Number(iso.slice(8))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`;

/**
 * @param {object[]} expenses
 * @param {{start: string, end: string}} range
 * @param {string} [asOf] today: when it falls inside the range the daily average uses the days elapsed so far
 * @returns {{spentPaise: number, incomePaise: number, dailyAvgPaise: number, count: number}}
 */
export function totals(expenses, range, asOf) {
  let spentPaise = 0;
  let incomePaise = 0;
  let count = 0;
  for (const x of expenses) {
    if (!live(x) || !inRange(x, range)) continue;
    if (isIncome(x)) incomePaise += x.amountPaise;
    else { spentPaise += x.amountPaise; count += 1; }
  }
  const through = asOf && asOf >= range.start && asOf < range.end ? asOf : range.end;
  const dailyAvgPaise = Math.round(spentPaise / daysInclusive(range.start, through));
  return { spentPaise, incomePaise, dailyAvgPaise, count };
}

/**
 * Spending per category, biggest first. share is paise / total as a fraction (not rounded).
 * Expenses without a subcategory sit under subcategoryId null.
 * @returns {{categoryId: string|null, paise: number, share: number, subs: {subcategoryId: string|null, paise: number}[]}[]}
 */
export function byCategory(expenses, range) {
  const rows = spending(expenses, range);
  const total = rows.reduce((a, x) => a + x.amountPaise, 0);
  const cats = new Map();
  for (const x of rows) {
    const key = x.categoryId ?? null;
    let c = cats.get(key);
    if (!c) cats.set(key, (c = { categoryId: key, paise: 0, subs: new Map() }));
    c.paise += x.amountPaise;
    const sk = x.subcategoryId ?? null;
    c.subs.set(sk, (c.subs.get(sk) || 0) + x.amountPaise);
  }
  return [...cats.values()]
    .map((c) => ({
      categoryId: c.categoryId,
      paise: c.paise,
      share: c.paise / total,
      subs: [...c.subs].map(([subcategoryId, paise]) => ({ subcategoryId, paise })).sort((a, b) => b.paise - a.paise),
    }))
    .sort((a, b) => b.paise - a.paise);
}

/**
 * Spend per bucket: a day for 'week' (Mon to Sun), a Monday-to-Sunday week for 'month' (the
 * first and last buckets only count days inside the month), a month for 'year'.
 * @returns {{label: string, paise: number}[]}
 */
export function series(expenses, kind, anchor) {
  const range = periodRange(kind, anchor);
  const rows = spending(expenses, range);
  let points;
  let indexOf;
  if (kind === 'week') {
    points = WEEKDAYS.map((label) => ({ label, paise: 0 }));
    indexOf = (x) => dayNumber(x.date) - dayNumber(range.start);
  } else if (kind === 'month') {
    const first = periodRange('week', range.start).start; // Monday on or before the 1st
    const count = Math.floor((dayNumber(range.end) - dayNumber(first)) / 7) + 1;
    points = Array.from({ length: count }, (_, i) => {
      const monday = new Date(Date.UTC(1970, 0, 1) + (dayNumber(first) + 7 * i) * DAY_MS);
      const iso = monday.toISOString().slice(0, 10); // UTC date of a UTC-built Date: no zone shift
      return { label: dayOfMonthLabel(iso < range.start ? range.start : iso), paise: 0 };
    });
    indexOf = (x) => Math.floor((dayNumber(x.date) - dayNumber(first)) / 7);
  } else {
    points = MONTHS.map((label) => ({ label, paise: 0 }));
    indexOf = (x) => Number(x.date.slice(5, 7)) - 1;
  }
  for (const x of rows) points[indexOf(x)].paise += x.amountPaise;
  return points;
}

/**
 * Merchants by spend (case-insensitive, trimmed). Expenses without a merchant are skipped.
 * @returns {{merchant: string, paise: number, count: number}[]}
 */
export function topMerchants(expenses, range, limit) {
  const m = new Map();
  for (const x of spending(expenses, range)) {
    const name = typeof x.merchant === 'string' ? x.merchant.trim() : '';
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = m.get(key) || { merchant: name, paise: 0, count: 0 };
    cur.paise += x.amountPaise;
    cur.count += 1;
    m.set(key, cur);
  }
  return [...m.values()]
    .sort((a, b) => b.paise - a.paise || b.count - a.count || a.merchant.localeCompare(b.merchant))
    .slice(0, limit);
}

/** deltaPct is null when the previous period has no spending (no division by zero). */
export function compareToPrevious(expenses, kind, anchor) {
  const current = totals(expenses, periodRange(kind, anchor)).spentPaise;
  const previousPaise = totals(expenses, periodRange(kind, shiftPeriod(kind, anchor, -1))).spentPaise;
  const deltaPct = previousPaise === 0 ? null : ((current - previousPaise) * 100) / previousPaise;
  return { previousPaise, deltaPct };
}
