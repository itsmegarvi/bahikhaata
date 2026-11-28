// Running-balance verification for imported statement rows (spec 7.2 step 8, 7.3).
// Pure, integer paise, exact comparison (no tolerance). Balances are authoritative: a wrong amount
// flags only its own row, a wrong balance flags its own row and the next one.

/** @typedef {import('./types.js').Txn} Txn */

const FLAG = 'balance-mismatch';
const signed = (t) => (t.type === 'income' ? t.amountPaise : -t.amountPaise);

/**
 * Walk rows in chronological order. Returns the indices (into `chrono`) that mismatch.
 * A row with a null balance is skipped; its signed amount still accumulates so the next row with a
 * balance is compared against the nearest previous known balance (or `opening`) plus the
 * intervening amounts.
 */
function scan(chrono, opening) {
  const bad = new Set();
  let prev = typeof opening === 'number' ? opening : null;
  let pending = 0;
  chrono.forEach((t, i) => {
    if (t.balancePaise === null) {
      pending += signed(t);
      return;
    }
    if (prev !== null && prev + pending + signed(t) !== t.balancePaise) bad.add(i);
    prev = t.balancePaise;
    pending = 0;
  });
  return bad;
}

/**
 * @param {Txn[]} txns
 * @param {number | null} [opening] opening balance in paise before the first chronological row
 * @returns {{txns: Txn[], ok: boolean, closingMatches: boolean | null, order: 'asc' | 'desc'}}
 *  - `order`: 'asc' when the list is oldest-first, 'desc' when newest-first. Both directions are
 *    evaluated; the one with fewer mismatches wins, ties go to 'asc'.
 *  - `txns`: new objects in the ORIGINAL order with `'balance-mismatch'` added (once) where needed.
 *  - `closingMatches`: null when `opening` is not a number or the last chronological row has a null
 *    balance; otherwise whether opening + income - expense equals that balance.
 *  - `ok`: no row mismatches and closingMatches is not false. Skipped null balances do not affect
 *    it; when every balance is null there is nothing to verify, so ok is true.
 */
export function verifyBalances(txns, opening = null) {
  const n = txns.length;
  const ascBad = scan(txns, opening);
  const rev = [...txns].reverse();
  const descBad = scan(rev, opening);
  const useDesc = descBad.size < ascBad.size;
  const order = useDesc ? 'desc' : 'asc';
  const badOrig = useDesc ? new Set([...descBad].map((i) => n - 1 - i)) : ascBad;

  const out = txns.map((t, i) => {
    const flags = [...t.flags];
    if (badOrig.has(i) && !flags.includes(FLAG)) flags.push(FLAG);
    return { ...t, flags };
  });

  const last = n ? (useDesc ? txns[0] : txns[n - 1]) : null;
  let closingMatches = null;
  if (typeof opening === 'number' && last && last.balancePaise !== null) {
    const total = txns.reduce((s, t) => s + signed(t), 0);
    closingMatches = opening + total === last.balancePaise;
  }
  return { txns: out, ok: badOrig.size === 0 && closingMatches !== false, closingMatches, order };
}
