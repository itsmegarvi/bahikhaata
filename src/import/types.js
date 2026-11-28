// Shared JSDoc types for the bank-statement import pipeline (no runtime code).

/**
 * A positioned piece of text from a PDF page.
 * `x` is measured from the left edge and `y` grows DOWNWARD from the top edge of the page
 * (PDF user units, 1/72 inch); `y` is the text baseline.
 * @typedef {{page: number, x: number, y: number, text: string}} Item
 */

/**
 * One table row as raw strings, before normalisation. Empty cells are ''.
 * @typedef {{date: string, details: string, debit: string, credit: string, balance: string, ref: string, page: number}} RawRow
 */

/**
 * A normalised transaction.
 * @typedef {{date: string, details: string, type: 'expense'|'income', amountPaise: number,
 *   balancePaise: number | null, ref: string | null, flags: string[]}} Txn
 */

export {};
