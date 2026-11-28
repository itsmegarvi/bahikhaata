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
  let checked = 0;
  chrono.forEach((t, i) => {
    if (t.balancePaise === null) {
      pending += signed(t);
      return;
    }
    if (prev !== null) {
      checked += 1;
      if (prev + pending + signed(t) !== t.balancePaise) bad.add(i);
    }
    prev = t.balancePaise;
    pending = 0;
  });
  bad.checked = checked;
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

/**
 * How much of the statement the balance check actually covered (final review I3): `checked` is
 * the number of rows whose arithmetic was evaluated (a row with a balance and a known previous
 * balance or opening), `readable` the rows with a balance at all.
 * @param {Txn[]} txns @param {number|null} [opening] @param {'asc'|'desc'} [order]
 * @returns {{checked: number, readable: number}}
 */
export function balanceCoverage(txns, opening = null, order = 'asc') {
  const list = Array.isArray(txns) ? txns : [];
  const chrono = order === 'desc' ? [...list].reverse() : list;
  return {
    checked: scan(chrono, typeof opening === 'number' ? opening : null).checked,
    readable: list.filter((t) => t.balancePaise !== null && t.balancePaise !== undefined).length,
  };
}

/**
 * The preview's balance line. Never says the balance checked out when nothing was checked.
 * @param {{ok: boolean, checked: number, total: number, readable: number}} r
 * @returns {{good: boolean, text: string}}
 */
export function balanceMessage({ ok, checked, total, readable }) {
  if (!ok) {
    return { good: false, text: 'The running balance does not add up on some rows (highlighted): a row may be misread or missing. Check them against your statement.' };
  }
  if (!checked) {
    return { good: false, text: readable ? 'Not enough balances could be read, so rows could not be verified.' : 'No balances could be read, so rows could not be verified.' };
  }
  if (checked < total) return { good: true, text: `${checked} of ${total} rows verified: the running balance checks out on those.` };
  return { good: true, text: 'Running balance checks out on every row.' };
}
