// Statement table parser: positioned PDF text items (or a CSV/XLSX matrix) -> raw transaction
// rows. Pure: no I/O, no globals, runs in the browser and in Node. Amounts and dates stay raw
// strings here; normalisation is the next stage.

import { COLUMN_IDS, cleanText, isDateText, isHeaderColumns, labelId, pickColumns } from './headers.js';

/** @typedef {import('./types.js').Item} Item */
/** @typedef {import('./types.js').RawRow} RawRow */
/**
 * Left edge (x) of each column. Columns that are not in the table are left out.
 * @typedef {Partial<Record<'date'|'details'|'debit'|'credit'|'balance'|'ref', number>>} ColumnMap
 */

/** An item joins a line when its baseline is within this much (pt) of the line's mean baseline. */
const Y_TOL = 3.5;
/** A dateless line holding only amounts joins the nearest date row within this much (pt). */
const FRAG_TOL = 6;
/** A header label wrapped onto a second line sits at most this far (pt) below the first. */
const HEADER_WRAP_GAP = 11;
/** A header label may be split into at most this many items on one line. */
const MAX_LABEL_ITEMS = 4;
/** Nominal font size (pt) used to estimate a text width when an item has no `w`. */
const EST_FONT = 7.5;
/** Inside the table, a continuation sits at most this many typical line pitches under the line before. */
const CONT_GAP_FACTOR = 1.75;
const DEFAULT_CONT_GAP = 24;
/** After the last row on a page, a continuation must sit within this factor of the wrap pitch... */
const TRAIL_WRAP_FACTOR = 1.15;
/** ...or, with no wrapped rows to learn from, clearly closer than the row pitch. */
const TRAIL_ROW_FACTOR = 0.85;
/** A column's text starts at least this far (pt) after the previous item on its line. */
const MIN_COLUMN_GAP = 3;
/** Override mode: an item may start this far (pt) left of its column's left edge. */
const EDGE_TOL = 3;
const AMOUNT = /^[-+]?(\d{1,3}(,\d{2,3})+|\d+)\.\d{2}(\s?(cr|dr))?$/i;
const FOOTER = /^\*|computer generated|system generated|page\s*\d+\s*(of|\/)\s*\d+|end of statement|statement summary|does not require/i;
const PAGE_NUMBER = /^(page\s*\d+(\s*(of|\/)\s*\d+)?|\d+\s*(of|\/)\s*\d+)$/i;
const EXCEL_SERIAL = /^\d{5}(\.\d+)?$/;
const AMOUNT_IDS = new Set(['debit', 'credit', 'balance']);

/**
 * Parse positioned statement text into raw rows.
 * @param {Item[]} items
 * @param {ColumnMap} [override] column left edges chosen by hand; skips the header search
 * @returns {{rows: RawRow[], headerFound: boolean, columns: ColumnMap | null}}
 */
export function parseStatementItems(items, override) {
  const lines = groupLines(sanitize(items));
  if (override && typeof override === 'object') {
    const columns = cleanOverride(override);
    return { rows: parseFrom(lines, 0, overrideLayout(columns)).rows, headerFound: false, columns };
  }
  // Header candidates are grouped by their label sequence (the recognised labels, left to
  // right): every occurrence of a sequence, on any page and at any x, is the same table. Each
  // group is parsed from its first occurrence, switching to each later occurrence's columns
  // when it is met. Groups with different sequences compete by evidence.
  /** @type {{header: Header, start: number, key: string}[]} */
  const groups = [];
  for (let i = 0; i < lines.length; i++) {
    const header = headerAt(lines, i);
    if (!header) continue;
    const key = labelSequence(header);
    if (!groups.some((g) => g.key === key)) groups.push({ header, start: i + header.consumed, key });
    i += header.consumed - 1;
  }
  const tried = groups.map((g) => {
    const layout = headerLayout(g.header, lines, g.start);
    return { layout, ...parseFrom(lines, g.start, layout, g.key) };
  });
  const best = pickByEvidence(tried.map((t) => ({ rows: t.rows, claims: t.rowLines })));
  if (best < 0) return { rows: [], headerFound: false, columns: null };
  const { rows, layout, minAnchor } = tried[best];
  return { rows, headerFound: true, columns: derivedColumns(layout, minAnchor) };
}

/** The recognised column ids of a header, left to right, e.g. "date,details,ref,debit,credit,balance". */
const labelSequence = (header) => Object.entries(header.cols).sort((a, b) => a[1] - b[1]).map(([id]) => id).join(',');

/** A row that looks like a transaction: a balance and exactly one of debit/credit. */
const plausible = (r) => Boolean(r.balance) && Boolean(r.debit) !== Boolean(r.credit);

/**
 * Choose among header candidates (in document order) by the rows each yields. A candidate's
 * rows that a LATER candidate also claims (the same lines, or matrix rows) are explained by
 * that later table and do not count for it. Most counted rows wins, then most plausible
 * counted rows, then the earliest. -1 when no candidate has a counted row.
 * @param {{rows: RawRow[], claims: unknown[]}[]} cands
 */
function pickByEvidence(cands) {
  let best = -1;
  let bestScore = [0, 0];
  cands.forEach((c, k) => {
    const later = new Set(cands.slice(k + 1).flatMap((o) => o.claims));
    const counted = c.rows.filter((_, n) => !later.has(c.claims[n]));
    const score = [counted.length, counted.filter(plausible).length];
    if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) { best = k; bestScore = score; }
  });
  return bestScore[0] > 0 ? best : -1;
}

/**
 * Parse CSV/XLSX rows (arrays of cell strings) into raw rows. Columns are found by header
 * label text in the first row that has the required labels and at least one date row under
 * it; rows above it are ignored.
 * @param {string[][]} matrix
 * @returns {{rows: RawRow[], headerFound: boolean}}
 */
export function parseMatrix(matrix) {
  const none = { rows: [], headerFound: false };
  if (!Array.isArray(matrix)) return none;
  const table = matrix.map((r) => (Array.isArray(r) ? Array.from(r, cleanText) : []));
  const colsOf = (r) => pickColumns(r.map((c) => (c ? labelId(c) : null)));
  const key = (cols) => JSON.stringify(Object.entries(cols).sort());
  /** @type {{h: number, cols: Record<string, number>}[]} */
  const groups = [];
  table.forEach((r, h) => {
    const cols = colsOf(r);
    if (isHeaderColumns(cols) && !groups.some((g) => key(g.cols) === key(cols))) groups.push({ h, cols });
  });
  const tried = groups.map((g) => matrixRows(table, g.h + 1, g.cols, colsOf));
  const best = pickByEvidence(tried.map((t) => ({ rows: t.rows, claims: t.rowIndex })));
  return best < 0 ? none : { rows: tried[best].rows, headerFound: true };
}

function matrixRows(table, from, cols, colsOf) {
  const cell = (r, id) => (id in cols ? r[cols[id]] ?? '' : '');
  /** @type {RawRow[]} */
  const rows = [];
  /** @type {number[]} */
  const rowIndex = [];
  let cur = null;
  for (let n = from; n < table.length; n++) {
    const r = table[n];
    if (r.every((c) => !c) || isHeaderColumns(colsOf(r))) continue;
    const date = cell(r, 'date');
    if (isDateText(date) || EXCEL_SERIAL.test(date)) {
      cur = { date, details: cell(r, 'details'), debit: cell(r, 'debit'), credit: cell(r, 'credit'),
        balance: cell(r, 'balance'), ref: cell(r, 'ref'), page: 1 };
      rows.push(cur);
      rowIndex.push(n);
    } else if (cur && 'details' in cols && r.every((c, i) => !c || i === cols.details)) {
      cur.details = [cur.details, cell(r, 'details')].filter(Boolean).join(' ');
    }
  }
  return { rows, rowIndex };
}

// ---------------------------------------------------------------- lines

/** @typedef {{page: number, x: number, y: number, xR: number, amount: boolean, text: string}} Pos */
/** @typedef {{page: number, y: number, items: Pos[]}} Line */

/** Well-formed items only, text cleaned, right edge added (from `w`, else estimated), sorted. */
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
    const w = Number.isFinite(it.w) && it.w > 0 ? it.w : estWidth(text);
    out.push({ page, x, y, xR: x + w, amount: AMOUNT.test(text), text });
  }
  return out.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
}

/** Group items into lines: same page, baseline within Y_TOL of the line's running mean. */
export function groupLines(items) {
  /** @type {(Line & {sum: number})[]} */
  const lines = [];
  for (const it of items) {
    const last = lines[lines.length - 1];
    if (last && last.page === it.page && Math.abs(it.y - last.sum / last.items.length) <= Y_TOL) {
      last.items.push(it);
      last.sum += it.y;
    } else {
      lines.push({ page: it.page, y: it.y, items: [it], sum: it.y });
    }
  }
  return lines.map((l) => ({ page: l.page, y: l.sum / l.items.length, items: l.items.sort((a, b) => a.x - b.x) }));
}

const lineText = (items) => items.map((it) => it.text).join(' ');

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

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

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
      const id = labelId(lineText(run));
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
    && !next.items.some((it) => it.amount || isDateText(it.text)) ? next : null;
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

// ---------------------------------------------------------------- column layout

/**
 * Columns as intervals, left to right: column k owns anchors in [lower_k, lower_{k+1}).
 * An item's anchor is its left edge, or its right edge for an amount (so right-aligned
 * amounts land in their own column whatever their length). `id` null = ignored column.
 * @typedef {{cols: {id: string | null, lower: number}[], dropLeft: boolean}} Layout
 */

/**
 * Header mode. The boundary between two header cells is the next header's left edge, so a
 * right-aligned amount under a left-aligned header (right edge just short of the next column)
 * stays put, and so does text under left-aligned headers.
 * Headers are taken to be centred when the dates of most date rows start left of the date
 * header. Then a column's text can start left of its header, and the boundary moves to the
 * leftmost text start in the gap between the previous header's right edge and this header's
 * left edge that has clear space (MIN_COLUMN_GAP) before it on its line.
 * @param {Header} header
 */
function headerLayout(header, lines, start) {
  const idAt = new Map(Object.entries(header.cols).map(([id, idx]) => [idx, id]));
  const cells = header.cells;
  const dateLines = [];
  for (let j = start; j < lines.length && !headerAt(lines, j); j++) {
    if (lines[j].items.some((it) => isDateText(it.text))) dateLines.push(lines[j]);
  }
  const centred = headersCentred(cells[header.cols.date], dateLines);
  const cols = cells.map((c, k) => {
    const id = idAt.get(k) ?? null;
    if (k === 0) return { id, lower: -Infinity };
    if (!centred) return { id, lower: c.x };
    const prev = cells[k - 1];
    const lo = Math.max(prev.x, Math.min(prev.xR, c.x));
    let first = Infinity;
    for (const l of dateLines) {
      l.items.forEach((it, n) => {
        const gap = n === 0 ? Infinity : it.x - l.items[n - 1].xR;
        if (!it.amount && it.x > lo && it.x < c.x && gap >= MIN_COLUMN_GAP) first = Math.min(first, it.x);
      });
    }
    return { id, lower: Number.isFinite(first) ? Math.max(lo, first - 1) : c.x };
  });
  return { cols, dropLeft: false };
}

/** True when, on most date rows, the date nearest the date header starts left of it. */
function headersCentred(dateHeader, dateLines) {
  let left = 0;
  for (const l of dateLines) {
    const dates = l.items.filter((it) => isDateText(it.text));
    const near = dates.reduce((a, b) => (Math.abs(b.x - dateHeader.x) < Math.abs(a.x - dateHeader.x) ? b : a));
    if (near.x < dateHeader.x - 1.5) left++;
  }
  return left * 2 > dateLines.length;
}

/** Override mode: the given left edges, nothing ignored; text left of every column is dropped. */
function overrideLayout(columns) {
  const cols = Object.entries(columns).sort((a, b) => a[1] - b[1]).map(([id, x]) => ({ id, lower: x - EDGE_TOL }));
  return { cols, dropLeft: true };
}

const anchorOf = (it) => (it.amount ? it.xR : it.x);

/** @returns {string | null} column id for an item */
function assign(layout, it) {
  const a = anchorOf(it);
  let id = null;
  let inside = false;
  for (const c of layout.cols) if (c.lower <= a) { id = c.id; inside = true; }
  if (!inside && !layout.dropLeft && layout.cols.length) return layout.cols[0].id;
  return id;
}

/** Only the known ids with finite numbers. */
function cleanOverride(override) {
  /** @type {ColumnMap} */
  const out = {};
  for (const id of COLUMN_IDS) if (Number.isFinite(override[id])) out[id] = override[id];
  return out;
}

/**
 * The column map we report: each column's lower boundary (ignored columns merge into the
 * column on their left), and for the first column the leftmost anchor it took. Passed back as
 * an override, it assigns the same way.
 */
function derivedColumns(layout, minAnchor) {
  /** @type {ColumnMap} */
  const out = {};
  for (const c of layout.cols) {
    if (!c.id) continue;
    out[c.id] = Number.isFinite(c.lower) ? c.lower + EDGE_TOL : (minAnchor[c.id] ?? 0);
  }
  return out;
}

// ---------------------------------------------------------------- rows

/**
 * @typedef {{line: Line, cells: Record<string, Pos[]>, kind: 'header'|'row'|'cont'|'frag'|'other', first?: boolean}} Classified
 */

/**
 * Rows from lines[start..] using a column layout. With `key`, a later header with the same
 * label sequence replaces the layout with its own columns (a repeated header, possibly at
 * another x offset); other headers are skipped.
 */
function parseFrom(lines, start, firstLayout, key = null) {
  /** @type {Classified[]} */
  const cls = [];
  let layout = firstLayout;
  for (let j = start; j < lines.length; j++) {
    const repeated = headerAt(lines, j);
    if (repeated) {
      cls.push({ line: lines[j], cells: {}, kind: 'header' });
      if (key !== null && labelSequence(repeated) === key) layout = headerLayout(repeated, lines, j + repeated.consumed);
      j += repeated.consumed - 1;
      continue;
    }
    const line = lines[j];
    /** @type {Record<string, Pos[]>} */
    const cells = {};
    for (const it of line.items) {
      const id = assign(layout, it);
      if (id) (cells[id] ??= []).push(it);
    }
    cls.push({ line, cells, kind: classify(line, cells), first: layout === firstLayout });
  }
  attachFragments(cls);

  // Line pitches: between rows, and between a line and its wrap inside the table.
  const laterRow = cls.map(() => false);
  for (let k = cls.length - 2, seen = new Map(); k >= 0; k--) {
    const n = cls[k + 1];
    if (n.kind === 'row') seen.set(n.line.page, true);
    laterRow[k] = seen.get(cls[k].line.page) === true;
  }
  const gaps = [];
  const rowGaps = [];
  const wrapGaps = [];
  for (let k = 1; k < cls.length; k++) {
    const [p, c] = [cls[k - 1], cls[k]];
    if (p.line.page !== c.line.page || p.kind === 'frag' || c.kind === 'frag') continue;
    const dy = c.line.y - p.line.y;
    gaps.push(dy);
    if (p.kind === 'row' && c.kind === 'row') rowGaps.push(dy);
    if (c.kind === 'cont' && (p.kind === 'row' || p.kind === 'cont') && laterRow[k]) wrapGaps.push(dy);
  }
  const contGap = gaps.length ? CONT_GAP_FACTOR * median(gaps) : DEFAULT_CONT_GAP;
  const wrapPitch = median(wrapGaps);
  const rowPitch = median(rowGaps);
  const trailGap = wrapPitch !== null ? TRAIL_WRAP_FACTOR * wrapPitch + 0.5 : rowPitch !== null ? TRAIL_ROW_FACTOR * rowPitch : 0;

  /** @type {RawRow[]} */
  const rows = [];
  /** @type {Line[]} the line each row starts on */
  const rowLines = [];
  /** @type {{row: RawRow, details: string[], ref: string[], page: number, y: number} | null} */
  let cur = null;
  let afterRepeatedHeader = false;
  /** @type {Record<string, number>} */
  const minAnchor = {};
  const accept = (cells, first) => {
    if (!first) return;
    for (const [id, its] of Object.entries(cells)) for (const it of its) minAnchor[id] = Math.min(minAnchor[id] ?? Infinity, anchorOf(it));
  };
  const text = (cells, id) => (cells[id] ?? []).map((it) => it.text).join(' ');

  cls.forEach((c, k) => {
    const { line, cells, kind } = c;
    if (kind === 'header') { afterRepeatedHeader = true; return; }
    if (kind === 'row') {
      const dateItem = cells.date.find((it) => isDateText(it.text));
      const details = text(cells, 'details');
      const ref = text(cells, 'ref');
      const row = { date: dateItem.text, details, debit: text(cells, 'debit'), credit: text(cells, 'credit'),
        balance: text(cells, 'balance'), ref, page: line.page };
      rows.push(row);
      rowLines.push(line);
      cur = { row, details: details ? [details] : [], ref: ref ? [ref] : [], page: line.page, y: line.y };
      accept(cells, c.first);
    } else if (kind === 'cont' && cur) {
      const dy = line.y - cur.y;
      const ok = line.page === cur.page
        ? dy <= (laterRow[k] ? contGap : trailGap)
        : afterRepeatedHeader && line.page === cur.page + 1;
      if (ok) {
        const d = text(cells, 'details');
        const r = text(cells, 'ref');
        if (d) cur.details.push(d);
        if (r) cur.ref.push(r);
        cur.row.details = cur.details.join(' ');
        cur.row.ref = cur.ref.join(' ');
        cur.page = line.page;
        cur.y = line.y;
        accept(cells, c.first);
      }
    }
    if (kind !== 'frag') afterRepeatedHeader = false;
  });
  return { rows, rowLines, minAnchor };
}

/**
 * row: a date in the date column. cont: no date and nothing in the date or amount columns,
 * some details or ref text, and not an obvious footer. frag: no date, only amounts.
 */
function classify(line, cells) {
  if ((cells.date ?? []).some((it) => isDateText(it.text))) return 'row';
  const ids = Object.keys(cells);
  if (ids.length && ids.every((id) => AMOUNT_IDS.has(id))) return 'frag';
  if (ids.some((id) => id === 'date' || AMOUNT_IDS.has(id))) return 'other';
  if (!cells.details && !cells.ref) return 'other';
  const t = lineText(line.items);
  return FOOTER.test(t) || PAGE_NUMBER.test(t) ? 'other' : 'cont';
}

/** Amount-only fragments (a row split by baseline jitter) join the nearest date row nearby. */
function attachFragments(cls) {
  cls.forEach((f) => {
    if (f.kind !== 'frag') return;
    let best = null;
    for (const c of cls) {
      if (c.kind !== 'row' || c.line.page !== f.line.page) continue;
      const d = Math.abs(c.line.y - f.line.y);
      if (d <= FRAG_TOL && (!best || d < Math.abs(best.line.y - f.line.y))) best = c;
    }
    if (!best) return;
    for (const [id, its] of Object.entries(f.cells)) best.cells[id] = [...(best.cells[id] ?? []), ...its].sort((a, b) => a.x - b.x);
  });
}
