// Member categorisation rules applied to imported transactions (pure, no I/O).
import { extractMerchant } from './merchant.js';

/** @typedef {import('./types.js').Txn} Txn */
/**
 * @typedef {{match: string, categoryId: string, subcategoryId?: string,
 *   type?: 'expense'|'income'|'transfer'}} Rule
 */

/**
 * Case-insensitive substring match of each rule over the narration plus the extracted
 * merchant and vpa. The first matching rule wins. Only a `type: 'transfer'` rule changes the
 * type; it first records the parser-derived type as `originalType` (only if not already set,
 * so re-applying rules keeps the first one). Empty / whitespace-only / non-string `match` values never match.
 * Returns a new object; the input is untouched.
 * @param {Txn} txn
 * @param {Rule[]} rules
 * @returns {Txn & {categoryId?: string, subcategoryId?: string}}
 */
export function applyRules(txn, rules) {
  const out = { ...txn, flags: Array.isArray(txn.flags) ? [...txn.flags] : txn.flags };
  if (!Array.isArray(rules) || rules.length === 0) return out;

  const { merchant, vpa } = extractMerchant(txn.details);
  const haystack = [txn.details, merchant, vpa]
    .filter((s) => typeof s === 'string')
    .join('\n')
    .toLowerCase();

  for (const rule of rules) {
    if (!rule || typeof rule.match !== 'string') continue;
    const needle = rule.match.trim().toLowerCase();
    if (!needle || !haystack.includes(needle)) continue;
    out.categoryId = rule.categoryId;
    if (rule.subcategoryId !== undefined) out.subcategoryId = rule.subcategoryId;
    if (rule.type === 'transfer') {
      // Keep the statement's debit/credit direction: refKeys and matching depend on it.
      if (out.originalType === undefined) out.originalType = txn.type;
      out.type = 'transfer';
    }
    return out;
  }
  return out;
}
