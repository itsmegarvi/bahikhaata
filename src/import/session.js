// The import preview model (spec 7.2-7.4): raw statement rows -> normalised, balance-checked,
// deduplicated, rule-categorised rows with merge offers, and the final per-row decisions that
// commitImport saves. Pure apart from planImport's hashing; no DOM, no network, no storage, so
// src/views/import.js stays DOM glue and all of this runs in Node tests.
import { normaliseRows } from './normalise.js';
import { balanceCoverage, verifyBalances } from './balance.js';
import { planImport } from './dedupe.js';
import { applyRules } from './rules.js';
import { extractMerchant } from './merchant.js';
import { findMergeOffers } from './match.js';
import { parseMatrix } from './tableParser.js';

/** @typedef {import('./types.js').RawRow} RawRow */
/** @typedef {import('./types.js').Txn} Txn */
/** @typedef {import('./rules.js').Rule} Rule */
/** @typedef {import('../db.js').Expense} Expense */
/** @typedef {import('../db.js').Category} Category */
/**
 * One statement row in the preview. `idx` is its index in the parsed statement (stable across
 * rebuilds, so user edits are keyed by it). `txn` carries planImport's refKey and the rule
 * result (categoryId/subcategoryId, type 'transfer' with originalType).
 * @typedef {{idx: number, txn: Txn & {refKey: string, categoryId?: string, subcategoryId?: string},
 *   merchant: string | null, vpa: string | null, merge: Expense | null, mergeDefault: boolean}} PreviewRow
 *   `merge` is the offered manual entry; `mergeDefault` is true only for an unambiguous offer
 *   (one candidate each way), so only those are ticked by default.
 * @typedef {{empty: boolean, headerFound: boolean, totalRows: number, order: 'asc'|'desc',
 *   ok: boolean, closingMatches: boolean | null, firstDate: string | null, lastDate: string | null,
 *   rows: PreviewRow[], skipped: number, edge: PreviewRow[]}} PreviewModel
 * @typedef {{categoryId?: string, subcategoryId?: string, date?: string, amountPaise?: number,
 *   exclude?: boolean, merge?: boolean}} RowEdit
 */

const FLAG_WORDS = {
  'bad-date': 'Date not recognised',
  'bad-amount': 'Amount not readable',
  'no-amount': 'No amount',
  'zero-amount': 'Amount is zero',
  'both-amounts': 'Both debit and credit filled in',
  'bad-balance': 'Balance not readable',
  'balance-mismatch': "Balance doesn't add up here",
  'possible-duplicate': 'Looks already imported',
};
const DUP = 'possible-duplicate';
/** A pipeline flag in plain words. */
export const flagWords = (flag) => FLAG_WORDS[flag] || flag;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** A real calendar date in YYYY-MM-DD. */
export function isValidDate(s) {
  const m = DATE_RE.exec(String(s));
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/**
 * @param {{rows: RawRow[], headerFound: boolean, override?: boolean, existing?: {refKey: string, deleted?: boolean}[],
 *   manual?: Expense[], rules?: Rule[], opening?: number | null}} input
 *   `override`: the rows came from a hand-made column mapping (headerFound is then false by design).
 *   `existing`: loadImportKeys output (own rows incl. tombstones). `manual`: own expenses for merge offers.
 *   `imported`: own rows that carry a refKey (from earlier imports or merges, tombstones included);
 *   a new row with the same date, amount and direction as one of them is flagged 'possible-duplicate'
 *   (spec 7.3), e.g. the same statement imported before in another format.
 * @returns {Promise<PreviewModel>}
 */
export async function buildPreview({ rows, headerFound, override = false, existing = [], manual = [], imported = [], rules = [], opening = null }) {
  const list = Array.isArray(rows) ? rows : [];
  const empty = list.length === 0 || (!headerFound && !override);
  const base = { empty, headerFound: Boolean(headerFound), totalRows: list.length, order: 'asc', ok: true,
    closingMatches: null, firstDate: null, lastDate: null, rows: [], skipped: 0, edge: [] };
  if (empty) return base;

  const verified = verifyBalances(normaliseRows(list), typeof opening === 'number' ? opening : null);
  const txns = verified.txns.map((t, idx) => ({ ...t, idx }));
  // planImport decides what is new; the second call (nothing known) gives every row its key so
  // the skipped ones can be shown. Same keys both times: they depend only on the rows and order.
  const [plan, all] = await Promise.all([
    planImport(txns, existing, { order: verified.order }),
    planImport(txns, [], { order: verified.order }),
  ]);
  const fresh = new Set(plan.toAdd.map((t) => t.idx));

  const dates = txns.map((t) => t.date).filter(isValidDate).sort();
  const firstDate = dates[0] ?? null;
  const lastDate = dates.at(-1) ?? null;

  const toRow = (t) => {
    const { idx, ...txn } = t;
    const { merchant, vpa } = extractMerchant(txn.details);
    return { idx, txn: applyRules(txn, rules), merchant, vpa, merge: null, mergeDefault: false };
  };
  const newRows = plan.toAdd.map(toRow);
  const offers = findMergeOffers(newRows.map((r) => r.txn), Array.isArray(manual) ? manual : []);
  for (const [i, o] of offers) {
    newRows[i].merge = o.expense;
    newRows[i].mergeDefault = o.unique;
  }
  // Possible duplicates: same day, amount and statement direction as a row an earlier import (or
  // merge) already saved. A stored transfer has lost its direction, so it matches either way.
  // Matching is one-to-one (final review I4): a stored row whose refKey this file already skipped
  // exactly is accounted for and flags nothing, and each remaining stored row flags at most one
  // new row (an exact direction match is used before a stored transfer).
  const skippedKeys = new Set(all.toAdd.filter((t) => !fresh.has(t.idx)).map((t) => t.refKey));
  const pool = (Array.isArray(imported) ? imported : [])
    .filter((e) => e && typeof e.refKey === 'string' && e.refKey && !skippedKeys.has(e.refKey));
  for (const r of newRows) {
    const dir = r.txn.originalType ?? r.txn.type;
    const same = (e) => e.date === r.txn.date && e.amountPaise === r.txn.amountPaise;
    let k = pool.findIndex((e) => same(e) && e.type === dir);
    if (k < 0) k = pool.findIndex((e) => same(e) && e.type === 'transfer');
    if (k < 0) continue;
    pool.splice(k, 1);
    if (!r.txn.flags.includes(DUP)) r.txn.flags.push(DUP);
  }

  // Statement-edge safeguard: a no-ref duplicate on the first or last date may be a different
  // transaction that the previous statement's occurrence numbering already used.
  const edge = all.toAdd
    .filter((t) => !fresh.has(t.idx) && !(typeof t.ref === 'string' && t.ref.trim())
      && (t.date === firstDate || t.date === lastDate))
    .map(toRow);

  const coverage = balanceCoverage(verified.txns, typeof opening === 'number' ? opening : null, verified.order);
  return { ...base, order: verified.order, ok: verified.ok, closingMatches: verified.closingMatches, ...coverage,
    firstDate, lastDate, rows: newRows, skipped: plan.skipped, edge };
}

const usable = (c) => c && !c.archived;

/** Category for "set all uncategorised": Other / Income / Transfer by kind, else the first of that kind. */
export function defaultCategoryFor(type, categories) {
  const kind = type === 'income' || type === 'transfer' ? type : 'expense';
  const pool = (categories || []).filter((c) => usable(c) && c.kind === kind);
  const named = { expense: 'other', income: 'income', transfer: 'transfer' }[kind];
  return (pool.find((c) => c.name.trim().toLowerCase() === named) ?? pool[0])?.id ?? null;
}

/**
 * The rule "always do this for <merchant>": match on the extracted merchant, else the VPA, else
 * the text the user chose. A transfer-kind category makes it a transfer rule. null when there
 * is nothing to match on.
 * @returns {Rule | null}
 */
export function ruleFromRow(row, categoryId, subcategoryId, categories, text) {
  const match = (row.merchant || row.vpa || (typeof text === 'string' ? text : '')).trim();
  if (!match || !categoryId) return null;
  const rule = { match, categoryId };
  if (subcategoryId) rule.subcategoryId = subcategoryId;
  if ((categories || []).find((c) => c.id === categoryId)?.kind === 'transfer') rule.type = 'transfer';
  return rule;
}

/**
 * Apply the user's edits to the preview and decide what gets saved.
 * - A row is blocked ('date', 'amount', 'category' problems) until fixed or excluded; Import is
 *   possible only with no blocked rows. Merged rows take the manual entry's category.
 * - Other flags never block; they are listed in `notes` and counted in `totals.review`.
 * - Choosing a transfer-kind category makes the row a transfer; any other category gives it the
 *   statement direction back (originalType ?? type).
 * - refKey always stays planImport's, even when the date or amount is fixed by hand, so
 *   re-importing the same file finds the row.
 * @param {PreviewModel} model
 * @param {{edits?: Map<number, RowEdit>, categories?: Category[], includeEdge?: Set<number>}} state
 */
export function finalRows(model, { edits = new Map(), categories = [], includeEdge = new Set() } = {}) {
  const cats = new Map((categories || []).map((c) => [c.id, c]));
  const items = [];
  const consider = (row, edgeRow) => {
    const e = edits.get(row.idx) || {};
    const t = row.txn;
    // A possible duplicate starts unticked ("include anyway"); other rows start included.
    const dup = !edgeRow && t.flags.includes(DUP);
    const include = edgeRow ? includeEdge.has(row.idx) : (e.exclude !== undefined ? !e.exclude : !dup);
    const merge = Boolean(row.merge) && !edgeRow && (e.merge ?? row.mergeDefault) === true;
    const categoryId = merge ? row.merge.categoryId : e.categoryId ?? t.categoryId;
    const subcategoryId = merge ? undefined : e.categoryId !== undefined ? e.subcategoryId : (e.subcategoryId ?? t.subcategoryId);
    let type = t.type;
    if (e.categoryId !== undefined && !merge) {
      type = cats.get(e.categoryId)?.kind === 'transfer' ? 'transfer' : (t.originalType ?? (t.type === 'transfer' ? 'expense' : t.type));
    }
    const date = e.date ?? t.date;
    const amountPaise = e.amountPaise ?? t.amountPaise;
    const problems = [];
    if (!isValidDate(date)) problems.push('date');
    if (!(Number.isSafeInteger(amountPaise) && amountPaise > 0)) problems.push('amount');
    const uncategorised = !merge && !usable(cats.get(categoryId));
    if (uncategorised) problems.push('category');
    const notes = t.flags.map(flagWords);
    if (row.merge) notes.push('Possible match to an entry you added by hand');
    items.push({ row, edge: edgeRow, dup, userExcluded: e.exclude === true, include, merge, categoryId, subcategoryId, type, date, amountPaise, problems, notes, uncategorised });
  };
  model.rows.forEach((r) => consider(r, false));
  model.edge.forEach((r) => consider(r, true));

  const toAdd = [];
  const merges = new Map();
  const totals = { rows: 0, expensePaise: 0, incomePaise: 0, review: 0, uncategorised: 0, blocked: 0, excluded: 0 };
  for (const it of items) {
    if (!it.include) {
      if (it.userExcluded) totals.excluded++;
      if (it.dup) totals.review++; // a possible duplicate needs a look even while unticked
      continue;
    }
    // Totals describe every included row (transfers excluded); blocked rows are also counted apart.
    totals.rows++;
    if (it.row.txn.flags.length) totals.review++;
    if (it.type === 'expense') totals.expensePaise += Math.max(0, it.amountPaise || 0);
    if (it.type === 'income') totals.incomePaise += Math.max(0, it.amountPaise || 0);
    if (it.uncategorised) totals.uncategorised++;
    if (it.problems.length) {
      totals.blocked++;
      continue;
    }
    if (it.merge) merges.set(toAdd.length, it.row.merge.id);
    const out = { refKey: it.row.txn.refKey, date: it.date, amountPaise: it.amountPaise, type: it.type, categoryId: it.categoryId };
    if (it.subcategoryId) out.subcategoryId = it.subcategoryId;
    const merchant = it.row.merchant || it.row.txn.details.replace(/\s+/g, ' ').trim();
    if (merchant) out.merchant = merchant.slice(0, 120);
    toAdd.push(out);
  }
  return { items, toAdd, merges, totals, canImport: totals.blocked === 0 && toAdd.length > 0 };
}

/**
 * Did the data change between the preview the user confirmed (`a`) and a refreshed one (`b`, built
 * from freshly loaded own expenses with the same edits)? Compares the rows to save (refKey and merge
 * target), the skipped count, the merge offers and every row's flags. Each argument is
 * {model: PreviewModel, out: ReturnType<typeof finalRows>}.
 */
export function previewDiffers(a, b) {
  const sig = ({ model, out }) => JSON.stringify({
    skipped: model.skipped,
    add: out.toAdd.map((r, i) => [r.refKey, out.merges.get(i) ?? null]),
    rows: model.rows.map((r) => [r.idx, r.txn.refKey, r.txn.flags, r.merge?.id ?? null, r.mergeDefault]),
    edge: model.edge.map((r) => r.idx),
  });
  return sig(a) !== sig(b);
}

/* ---------------- file and matrix helpers ---------------- */

/**
 * What kind of file this is, from its first bytes (then its name).
 * @returns {'pdf' | 'sheet' | 'csv' | null} 'sheet' = an XLSX/XLS workbook
 */
export function fileKind(name, bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'pdf'; // %PDF
  if (starts(0x50, 0x4b, 0x03, 0x04)) return 'sheet'; // zip (xlsx)
  if (starts(0xd0, 0xcf, 0x11, 0xe0)) return 'sheet'; // OLE (xls)
  // Anything else with a statement-like extension is read as text by SheetJS ('csv' kind), which
  // detects HTML tables and tab- or comma-separated text: SBI "Excel" downloads are often an HTML
  // table or tab-delimited text named .xls (final review M6).
  if (/\.(csv|tsv|txt|xls|xlsx)$/i.test(name || '')) return 'csv';
  return null;
}

/** Whether any sheet has a non-blank cell (SheetJS found something table-like). */
export function hasTable(matrices) {
  return (matrices || []).some((m) => (m || []).some((row) => (row || []).some((c) => String(c ?? '').trim() !== '')));
}

/** Of several sheets' matrices, the first with a statement table. */
export function parseSheets(matrices) {
  for (let sheet = 0; sheet < (matrices || []).length; sheet++) {
    const r = parseMatrix(matrices[sheet]);
    if (r.headerFound && r.rows.length) return { ...r, sheet };
  }
  return { rows: [], headerFound: false, sheet: -1 };
}

const MAP_LABELS = { date: 'Date', details: 'Details', debit: 'Debit', credit: 'Credit', balance: 'Balance', ref: 'Ref' };

/**
 * Parse a matrix with a hand-made column mapping (column id -> cell index), by putting a
 * synthetic header row on top and reusing parseMatrix. A missing balance column maps to an
 * empty virtual column (balances then cannot be checked).
 * @param {unknown[][]} matrix
 * @param {Partial<Record<'date'|'details'|'debit'|'credit'|'balance'|'ref', number>>} mapping
 */
export function matrixWithMapping(matrix, mapping) {
  const table = Array.isArray(matrix) ? matrix : [];
  const width = table.reduce((w, r) => Math.max(w, Array.isArray(r) ? r.length : 0), 0);
  const map = { ...mapping };
  if (!Number.isInteger(map.date) || !(Number.isInteger(map.debit) || Number.isInteger(map.credit))) {
    return { rows: [], headerFound: false };
  }
  if (!Number.isInteger(map.balance)) map.balance = width;
  const header = new Array(width + 1).fill('');
  for (const [id, col] of Object.entries(map)) if (Number.isInteger(col) && MAP_LABELS[id]) header[col] = MAP_LABELS[id];
  return parseMatrix([header, ...table]);
}
