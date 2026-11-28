// Match imported transactions to unlinked manual entries (pure, no I/O).

/** @typedef {import('./types.js').Txn} Txn */
/** @typedef {import('../db.js').Expense} Expense */

const WINDOW_DAYS = 3; // inclusive
const DAY_MS = 86400000;

function dayNumber(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

function eligible(e) {
  return e && e.source === 'manual' && !e.refKey && !e.deleted;
}

/**
 * Pair each imported txn with at most one unlinked manual expense of the same amount whose type
 * equals the txn's `originalType ?? type` (statement direction) or its current `type`, and
 * dated within 3 days (inclusive), one-to-one. Pairs are chosen greedily over all candidates:
 * closest date first, then the earliest manual `createdAt`, then list order.
 * @param {(Txn & {refKey: string})[]} txns
 * @param {Expense[]} manual
 * @returns {Map<number, Expense>} txn index -> manual expense
 */
export function findMergeCandidates(txns, manual) {
  const result = new Map();
  if (!Array.isArray(txns) || !Array.isArray(manual)) return result;

  const pool = manual
    .map((e, j) => ({ e, j, day: eligible(e) ? dayNumber(e.date) : null }))
    .filter((c) => c.day !== null);

  const pairs = [];
  txns.forEach((t, i) => {
    const tDay = dayNumber(t.date);
    if (tDay === null) return;
    for (const c of pool) {
      if (c.e.amountPaise !== t.amountPaise) continue;
      // Statement direction (originalType) is the reliable signal; the rule-set type also counts.
      if (c.e.type !== (t.originalType ?? t.type) && c.e.type !== t.type) continue;
      const diff = Math.abs(c.day - tDay);
      if (diff <= WINDOW_DAYS) pairs.push({ i, j: c.j, e: c.e, diff });
    }
  });

  pairs.sort(
    (a, b) =>
      a.diff - b.diff ||
      (a.e.createdAt ?? Infinity) - (b.e.createdAt ?? Infinity) ||
      a.i - b.i ||
      a.j - b.j,
  );

  const usedManual = new Set();
  for (const p of pairs) {
    if (result.has(p.i) || usedManual.has(p.j)) continue;
    result.set(p.i, p.e);
    usedManual.add(p.j);
  }
  return result;
}

/**
 * findMergeCandidates' pairing plus whether the offer is unambiguous: `unique` is true only when the
 * row had exactly one eligible manual entry AND that manual entry had exactly one eligible row
 * (same amount, matching direction, within 3 days). The preview ticks only unique offers.
 * @param {(Txn & {refKey: string})[]} txns
 * @param {Expense[]} manual
 * @returns {Map<number, {expense: Expense, unique: boolean}>} txn index -> offer
 */
export function findMergeOffers(txns, manual) {
  const pairs = findMergeCandidates(txns, manual);
  const offers = new Map();
  if (!pairs.size) return offers;
  const perRow = new Map();
  const perManual = new Map();
  txns.forEach((t, i) => {
    const tDay = dayNumber(t.date);
    if (tDay === null) return;
    for (const e of manual) {
      if (!eligible(e) || e.amountPaise !== t.amountPaise) continue;
      if (e.type !== (t.originalType ?? t.type) && e.type !== t.type) continue;
      const day = dayNumber(e.date);
      if (day === null || Math.abs(day - tDay) > WINDOW_DAYS) continue;
      perRow.set(i, (perRow.get(i) || 0) + 1);
      perManual.set(e, (perManual.get(e) || 0) + 1);
    }
  });
  for (const [i, e] of pairs) offers.set(i, { expense: e, unique: perRow.get(i) === 1 && perManual.get(e) === 1 });
  return offers;
}
