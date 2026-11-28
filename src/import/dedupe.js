// refKey computation and import planning (pure; the only I/O is crypto.subtle).
//
// Canonical strings hashed with SHA-256 (hex, lower-case, 64 chars):
//   with a bank ref:  `ref|<ref>|<date>|<amountPaise>|<type>`            (occurrence 0)
//                     `ref|<ref>|<date>|<amountPaise>|<type>|<occurrence>` (occurrence >= 1)
//   without a ref:    `noref|<date>|<amountPaise>|<type>|<details>|<occurrence>`
// where <type> is `txn.originalType ?? txn.type` (the statement direction, so a transfer rule
// never changes a key), <ref> has ALL whitespace removed, <details> is lower-cased with ALL whitespace
// removed (punctuation kept), and an empty/blank ref counts as no ref. Removing every space makes a PDF
// line wrap ("CRED C LUB", "4897 691162093") key the same as the CSV/XLS text ("CRED CLUB"). Occurrence is 0-based and numbered in CHRONOLOGICAL order
// among rows of one import sharing the same group key (see planImport).

/** @typedef {import('./types.js').Txn} Txn */

function normRef(ref) {
  const r = typeof ref === 'string' ? ref.replace(/\s+/g, '') : '';
  return r || null;
}

/** The statement's debit/credit direction, immune to transfer rules (see rules.js). */
function keyType(txn) {
  return txn.originalType ?? txn.type;
}

function normDetails(details) {
  return String(details ?? '').replace(/\s+/g, '').toLowerCase();
}

/** The canonical string hashed into a refKey (format documented at the top of this file). */
function canonical(txn, occurrence) {
  const ref = normRef(txn.ref);
  if (ref) {
    const base = `ref|${ref}|${txn.date}|${txn.amountPaise}|${keyType(txn)}`;
    return occurrence > 0 ? `${base}|${occurrence}` : base;
  }
  return `noref|${txn.date}|${txn.amountPaise}|${keyType(txn)}|${normDetails(txn.details)}|${occurrence}`;
}

/** Group key: rows with the same key are numbered 0, 1, 2... by occurrence. */
function groupKey(txn) {
  const ref = normRef(txn.ref);
  return ref
    ? `ref|${ref}|${txn.date}|${txn.amountPaise}|${keyType(txn)}`
    : `noref|${txn.date}|${txn.amountPaise}|${keyType(txn)}|${normDetails(txn.details)}`;
}

async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {Txn} txn
 * @param {number} occurrence 0-based index among identical rows of the same import
 * @returns {Promise<string>} 64-char lower-case hex SHA-256
 */
export function refKeyFor(txn, occurrence) {
  return sha256Hex(canonical(txn, occurrence));
}

/**
 * Assign refKeys and drop rows already known (live or tombstoned).
 * Occurrences are numbered chronologically: top-down for an ascending list, bottom-up when
 * `opts.order === 'desc'`, so the same transactions get the same keys either way. `toAdd`
 * keeps the original list order.
 * @param {Txn[]} txns
 * @param {{refKey: string, deleted?: boolean}[]} existing
 * @param {{order?: 'asc'|'desc'}} [opts]
 * @returns {Promise<{toAdd: (Txn & {refKey: string})[], skipped: number}>}
 */
export async function planImport(txns, existing, opts = {}) {
  const list = Array.isArray(txns) ? txns : [];
  const known = new Set((existing || []).map((e) => e && e.refKey).filter(Boolean));

  const occurrences = new Array(list.length);
  const counts = new Map();
  const desc = opts && opts.order === 'desc';
  for (let k = 0; k < list.length; k++) {
    const i = desc ? list.length - 1 - k : k;
    const g = groupKey(list[i]);
    const n = counts.get(g) || 0;
    occurrences[i] = n;
    counts.set(g, n + 1);
  }

  const keys = await Promise.all(list.map((t, i) => refKeyFor(t, occurrences[i])));

  const toAdd = [];
  let skipped = 0;
  list.forEach((t, i) => {
    if (known.has(keys[i])) {
      skipped++;
      return;
    }
    toAdd.push({ ...t, flags: Array.isArray(t.flags) ? [...t.flags] : t.flags, refKey: keys[i] });
  });
  return { toAdd, skipped };
}
