// Statement table parser: positioned PDF text items (or a CSV/XLSX matrix) -> raw transaction
// rows. Pure: no I/O, no globals, runs in the browser and in Node. Amounts and dates stay raw
// strings here; normalisation is the next stage.

import { COLUMN_IDS, cleanText, isDateText, isHeaderColumns, labelId, pickColumns } from './headers.js';

/** @typedef {import('./types.js').Item} Item */
/** @typedef {import('./types.js').RawRow} RawRow */
/**
 * Left x of each column. Columns that are not in the table are left out.
 * @typedef {Partial<Record<'date'|'details'|'debit'|'credit'|'balance'|'ref', number>>} ColumnMap
 */

/** Items whose baselines differ by at most this much (pt) are on the same line. */
const Y_TOL = 3;
/** A header label wrapped onto a second line sits at most this far (pt) below the first. */
const HEADER_WRAP_GAP = 11;
/** A header label may be split into at most this many items on one line. */
const MAX_LABEL_ITEMS = 4;
/** Nominal font size (pt) used to estimate text widths; statements use 7-9 pt. */
const EST_FONT = 7.5;
/** A continuation line may sit at most this many typical line pitches below the line before it. */
const CONT_GAP_FACTOR = 1.75;
const DEFAULT_CONT_GAP = 24;
/** Override mode: an item may start this far (pt) left of its column's left edge. */
const EDGE_TOL = 3;
const PAGE_NUMBER = /^(page\s*\d+(\s*(of|\/)\s*\d+)?|\d+\s*(of|\/)\s*\d+)$/i;
const EXCEL_SERIAL = /^\d{5}(\.\d+)?$/;

/**
 * Parse positioned statement text into raw rows.
 * @param {Item[]} items
 * @param {ColumnMap} [override] column left edges chosen by hand; skips the header search
 * @returns {{rows: RawRow[], headerFound: boolean, columns: ColumnMap | null}}
 */
export function parseStatementItems(items, override) {
  const lines = groupLines(sanitize(items));
  const columns = override && typeof override === 'object' ? cleanOverride(override) : null;

  let start = 0;
  let assign;
  let header = null;
  if (columns) {
    assign = intervalAssigner(columns);
  } else {
    for (let i = 0; i < lines.length && !header; i++) {
      header = headerAt(lines, i);
      if (header) start = i + header.consumed;
    }
    if (!header) return { rows: [], headerFound: false, columns: null };
    assign = nearestAssigner(header);
  }

  const contGap = continuationGap(lines, start);
  /** @type {RawRow[]} */
  const rows = [];
  /** @type {{row: RawRow, details: string[], page: number, y: number} | null} */
  let cur = null;
  let afterRepeatedHeader = false;
  /** @type {Record<string, number>} */
  const minX = {};
  const accept = (cells) => {
    for (const [id, its] of Object.entries(cells)) for (const it of its) minX[id] = Math.min(minX[id] ?? Infinity, it.x);
  };

  for (let j = start; j < lines.length; j++) {
    const line = lines[j];
    const repeated = headerAt(lines, j);
    if (repeated) {
      j += repeated.consumed - 1;
      afterRepeatedHeader = true;
      continue;
    }
    /** @type {Record<string, Line['items']>} */
    const cells = {};
    let outside = false;
    for (const it of line.items) {
      const id = assign(it);
      if (id) (cells[id] ??= []).push(it);
      if (id !== 'details') outside = true;
    }
    const dateItem = (cells.date ?? []).find((it) => isDateText(it.text));
    if (dateItem) {
      const text = (id) => (cells[id] ?? []).map((it) => it.text).join(' ');
      const details = text('details');
      const row = { date: dateItem.text, details, debit: text('debit'), credit: text('credit'),
        balance: text('balance'), ref: text('ref'), page: line.page };
      rows.push(row);
      cur = { row, details: details ? [details] : [], page: line.page, y: line.y };
      accept(cells);
    } else if (cur && !outside && cells.details && !PAGE_NUMBER.test(lineText(line))
      && ((line.page === cur.page && line.y - cur.y <= contGap)
        || (afterRepeatedHeader && line.page === cur.page + 1))) {
      cur.details.push(cells.details.map((it) => it.text).join(' '));
      cur.row.details = cur.details.join(' ');
      cur.page = line.page;
      cur.y = line.y;
      accept(cells);
    }
    afterRepeatedHeader = false;
  }

  if (columns) return { rows, headerFound: false, columns };
  return { rows, headerFound: true, columns: derivedColumns(header, minX) };
}

/**
 * Parse CSV/XLSX rows (arrays of cell strings) into raw rows. Columns are found by header
 * label text in the first row that has the required labels; rows above it are ignored.
 * @param {string[][]} matrix
 * @returns {{rows: RawRow[], headerFound: boolean}}
 */
export function parseMatrix(matrix) {
  const none = { rows: [], headerFound: false };
  if (!Array.isArray(matrix)) return none;
  const table = matrix.map((r) => (Array.isArray(r) ? Array.from(r, cleanText) : []));
  const colsOf = (r) => pickColumns(r.map((c) => (c ? labelId(c) : null)));
  const h = table.findIndex((r) => isHeaderColumns(colsOf(r)));
  if (h < 0) return none;
  const cols = colsOf(table[h]);
  const cell = (r, id) => (id in cols ? r[cols[id]] ?? '' : '');

  /** @type {RawRow[]} */
  const rows = [];
  let cur = null;
  for (const r of table.slice(h + 1)) {
    if (r.every((c) => !c) || isHeaderColumns(colsOf(r))) continue;
    const date = cell(r, 'date');
    if (isDateText(date) || EXCEL_SERIAL.test(date)) {
      cur = { date, details: cell(r, 'details'), debit: cell(r, 'debit'), credit: cell(r, 'credit'),
        balance: cell(r, 'balance'), ref: cell(r, 'ref'), page: 1 };
      rows.push(cur);
    } else if (cur && 'details' in cols && r.every((c, i) => !c || i === cols.details)) {
      cur.details = [cur.details, cell(r, 'details')].filter(Boolean).join(' ');
    }
  }
  return { rows, headerFound: true };
}

// ---------------------------------------------------------------- lines

/** @typedef {{page: number, x: number, y: number, xR: number, text: string}} Pos */
/** @typedef {{page: number, y: number, items: Pos[]}} Line */

/** Well-formed items only, text cleaned, estimated right edge added, sorted by page, y, x. */
function sanitize(items) {
  if (!Array.isArray(items)) return [];
  /** @type {Pos[]} */
  const out = [];
  for (const it of items) {
    if (!it || typeof it !== 'object' || typeof it.text !== 'string') continue;
    const { x, y } = it;
    const text = cleanText(it.text);
    if (!text || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    const page = Number.isFinite(it.page) ? it.page : 1;
    out.push({ page, x, y, xR: x + estWidth(text), text });
  }
  return out.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
}

/** Group items into lines: same page, baseline within Y_TOL of the line's first item. */
function groupLines(items) {
  /** @type {Line[]} */
  const lines = [];
  for (const it of items) {
    const last = lines[lines.length - 1];
    if (last && last.page === it.page && it.y - last.y <= Y_TOL) last.items.push(it);
    else lines.push({ page: it.page, y: it.y, items: [it] });
  }
  for (const l of lines) l.items.sort((a, b) => a.x - b.x);
  return lines;
}

const lineText = (line) => line.items.map((it) => it.text).join(' ');

/** Rough Helvetica width of `text` at EST_FONT, in pt. */
function estWidth(text) {
  let em = 0;
  for (const ch of text) {
    if (/[0-9]/.test(ch)) em += 0.556;
    else if (/[ .,:;'|!iljI]/.test(ch)) em += 0.278;
    else if (/[-/()frt]/.test(ch)) em += 0.333;
    else if (/[mwMW]/.test(ch)) em += 0.86;
    else if (/[A-Z]/.test(ch)) em += 0.68;
    else em += 0.53;
  }
  return em * EST_FONT;
}

/** Twice-ish the typical distance between consecutive table lines on a page. */
function continuationGap(lines, start) {
  const gaps = [];
  for (let k = start + 1; k < lines.length; k++) {
    if (lines[k].page === lines[k - 1].page) gaps.push(lines[k].y - lines[k - 1].y);
  }
  if (!gaps.length) return DEFAULT_CONT_GAP;
  gaps.sort((a, b) => a - b);
  return CONT_GAP_FACTOR * gaps[Math.floor(gaps.length / 2)];
}

// ---------------------------------------------------------------- header

/** @typedef {{id: string | null, x: number, xR: number}} HeaderCell */
/** @typedef {{cells: HeaderCell[], cols: Record<string, number>, consumed: number}} Header */

/**
 * Header cells from one line's items: runs of up to MAX_LABEL_ITEMS adjacent items that
 * together read as a label become one cell (longest run first); other items are cells with
 * no id (unrecognised columns, whose text is then ignored).
 * @param {Pos[]} items
 */
function headerCells(items) {
  /** @type {HeaderCell[]} */
  const cells = [];
  for (let i = 0; i < items.length;) {
    let n = Math.min(MAX_LABEL_ITEMS, items.length - i);
    for (; n > 0; n--) {
      const run = items.slice(i, i + n);
      const id = labelId(run.map((it) => it.text).join(' '));
      if (id) { cells.push({ id, x: run[0].x, xR: Math.max(...run.map((it) => it.xR)) }); break; }
    }
    if (n === 0) { cells.push({ id: null, x: items[i].x, xR: items[i].xR }); n = 1; }
    i += n;
  }
  return cells;
}

const overlaps = (a, b) => a.x <= b.xR + 2 && b.x <= a.xR + 2;

/** Items of a two-line header: each lower item is appended to the upper item above it. */
function stackLines(upper, lower) {
  const merged = upper.map((u) => ({ ...u }));
  const extra = [];
  for (const l of lower) {
    const u = merged.find((m) => overlaps(m, l));
    if (u) { u.text = `${u.text} ${l.text}`; u.xR = Math.max(u.xR, l.xR); } else extra.push(l);
  }
  return [...merged, ...extra].sort((a, b) => a.x - b.x);
}

/** @returns {Header | null} the header starting at lines[i], if there is one */
function headerAt(lines, i) {
  const line = lines[i];
  const next = lines[i + 1];
  const wrapLine = next && next.page === line.page && next.y - line.y <= HEADER_WRAP_GAP
    && !next.items.some((it) => isDateText(it.text)) ? next : null;
  const build = (items) => {
    const cells = headerCells(items);
    const cols = pickColumns(cells.map((c) => c.id));
    return isHeaderColumns(cols) ? { cells, cols } : null;
  };
  const one = build(line.items);
  const two = wrapLine ? build(stackLines(line.items, wrapLine.items)) : null;
  if (two && (!one || Object.keys(two.cols).length >= Object.keys(one.cols).length)) return { ...two, consumed: 2 };
  if (!one) return null;
  const swallow = wrapLine && wrapLine.items.every((it) => one.cells.some((c) => overlaps(c, it)));
  return { ...one, consumed: swallow ? 2 : 1 };
}

// ---------------------------------------------------------------- column assignment

/**
 * Header mode: an item goes to the header cell whose left edge or (estimated) right edge is
 * nearest its own, so left-aligned text matches by left edge and right-aligned amounts match
 * by right edge even when their left edge is nearer the previous column. Unrecognised header
 * cells (e.g. Value Date) catch their own column's text, which is dropped.
 * @param {Header} header
 */
function nearestAssigner(header) {
  const idAt = new Map(Object.entries(header.cols).map(([id, idx]) => [idx, id]));
  const anchors = header.cells.map((c, idx) => ({ ...c, id: idAt.get(idx) ?? null }));
  return (it) => {
    let best = null;
    let bestD = Infinity;
    for (const a of anchors) {
      const d = Math.min(Math.abs(it.x - a.x), Math.abs(it.xR - a.xR));
      if (d < bestD) { bestD = d; best = a.id; }
    }
    return best;
  };
}

/** Override mode: an item goes to the column whose left edge is the last one at or before it. */
function intervalAssigner(columns) {
  const edges = Object.entries(columns).sort((a, b) => a[1] - b[1]);
  return (it) => {
    let id = null;
    for (const [k, x] of edges) if (x <= it.x + EDGE_TOL) id = k;
    return id;
  };
}

/** Only the known ids with finite numbers. */
function cleanOverride(override) {
  /** @type {ColumnMap} */
  const out = {};
  for (const id of COLUMN_IDS) if (Number.isFinite(override[id])) out[id] = override[id];
  return out;
}

/**
 * Column left edges for the map we report: the leftmost of the header label and the cells
 * that went into accepted rows. Passed back as an override, it assigns the same way.
 * Falls back to the header label positions if the result is not in header order.
 */
function derivedColumns(header, minX) {
  const ids = Object.entries(header.cols).sort((a, b) => a[1] - b[1]).map(([id]) => id);
  /** @type {ColumnMap} */
  const fromHeader = {};
  /** @type {ColumnMap} */
  const out = {};
  for (const id of ids) {
    fromHeader[id] = header.cells[header.cols[id]].x;
    out[id] = Math.min(fromHeader[id], minX[id] ?? Infinity);
  }
  const ordered = ids.every((id, k) => k === 0 || out[ids[k - 1]] < out[id]);
  return ordered ? out : fromHeader;
}
