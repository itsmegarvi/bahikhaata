// Shared JSDoc types for the bank-statement import pipeline (no runtime code).

/**
 * A positioned piece of text from a PDF page.
 * `x` is measured from the left edge and `y` grows DOWNWARD from the top edge of the page
 * (PDF user units, 1/72 inch); `y` is the text baseline. `w`, when present, is the width of the
 * text in the same units as `x` (so `x + w` is its right edge); the table parser estimates it
 * when it is missing.
 * @typedef {{page: number, x: number, y: number, w?: number, text: string}} Item
 */

/**
 * One table row as raw strings, before normalisation. Empty cells are ''.
 * @typedef {{date: string, details: string, debit: string, credit: string, balance: string, ref: string, page: number}} RawRow
 */

/**
 * A normalised transaction. `type` may become 'transfer' via applyRules, which then keeps the
 * parser-derived direction in `originalType` (refKeys and matching use `originalType ?? type`).
 * @typedef {{date: string, details: string, type: 'expense'|'income'|'transfer', amountPaise: number,
 *   balancePaise: number | null, ref: string | null, flags: string[],
 *   originalType?: 'expense'|'income'}} Txn
 */

export {};
