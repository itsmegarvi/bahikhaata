// Synthetic SBI-like statement PDFs for the import pipeline tests. All names, numbers and
// narrations are fake. The layout is planned first as a list of positioned text items, then
// drawn with pdfkit (which, unlike pdf-lib, can write real encrypted PDFs), so the returned
// `items` are exactly what a correct extraction should give back.
//
// Coordinates follow the pipeline's Item convention: x from the left edge, y = text baseline
// measured DOWN from the top edge, in PDF points. Page size is A4 (595.28 x 841.89).

import PDFDocument from 'pdfkit';

/** @typedef {import('../../src/import/types.js').Item} Item */
/**
 * @typedef {{date: string, details: string, debit?: string, credit?: string, balance: string, ref?: string,
 *   valueDate?: string, refCont?: string}} FixtureRow
 * `refCont` is a second line of the ref cell, drawn in the ref column on the row's first
 * continuation line (needs `wrapEvery` to give the narration at least two lines).
 */

export const PAGE = { width: 595.28, height: 841.89, margin: 40 };
export const LABELS = { date: 'Date', details: 'Details', debit: 'Debit', credit: 'Credit', balance: 'Balance', ref: 'Ref No.',
  valueDate: 'Value Date' };
export const WIDTHS = { date: 50, details: 225, debit: 55, credit: 55, balance: 65, ref: 65, valueDate: 50 };
export const FONT_SIZE = 7;
export const LINE = 14; // distance between table lines
const AMOUNT_COLS = new Set(['debit', 'credit', 'balance']);
const CELL_PAD = 2; // left padding (or right padding for right-aligned amounts)
const TOP = 50; // baseline of the first line on every page
const BOTTOM = PAGE.height - 50; // no table line below this baseline (footer goes under it)
const PREAMBLE_VALUE_X = 170;

/**
 * Build a statement PDF and the items a correct extraction returns.
 *
 * @param {object} opts
 * @param {string[]} opts.columnOrder column ids left to right, any subset/permutation of
 *   date, details, debit, credit, balance, ref, valueDate (a second date column, as on real SBI
 *   statements; its cells come from each row's `valueDate`)
 * @param {FixtureRow[]} opts.rows
 * @param {boolean} [opts.preamble] title, account details and account summary blocks above the table (page 1)
 * @param {boolean} [opts.repeatHeader] draw the header row again at the top of every later page
 * @param {number} [opts.wrapEvery] split each narration into chunks of this many characters;
 *   chunks after the first go on continuation lines with every other cell empty
 * @param {number} [opts.rowsPerPage] max table lines (rows + continuation lines) per page,
 *   to force page breaks; default is as many as fit
 * @param {string} [opts.password] encrypt (AES-256) with this user password
 * @param {'left' | 'right'} [opts.amountAlign] 'right' right-aligns debit, credit and balance
 *   cells and their headers on the column's right edge; default 'left'
 * @param {Partial<Record<string, string>>} [opts.labels] override header labels, e.g. {debit: 'Withdrawal'}
 * @param {boolean} [opts.footer] "Page n of N" and a disclaimer line at the bottom of every page
 * @param {'left' | 'right' | 'center'} [opts.headerAlign] header label placement, independent of
 *   amountAlign: 'left' = every label at its column's left edge; 'right' = debit, credit and
 *   balance labels on the column's right edge, the rest left; 'center' = every label centred.
 *   Default: labels are placed like their column's cells (so amountAlign 'right' moves them too)
 * @param {number} [opts.fontSize] font size in pt (default 7); column widths and the table line
 *   pitch scale with it, and the page gets wider if the table needs it
 * @param {number} [opts.wrapPitch] distance from a row's line to its continuation lines and
 *   between continuation lines (default: the table line pitch)
 * @returns {Promise<{pdf: Uint8Array, items: Item[]}>} items carry `w`, the real Helvetica width
 */
export async function makeStatement(opts) {
  const { columnOrder, rows, preamble = false, repeatHeader = false, wrapEvery, rowsPerPage = Infinity,
    password, amountAlign = 'left', labels = {}, footer = false, headerAlign, fontSize = FONT_SIZE, wrapPitch } = opts;
  for (const id of columnOrder) if (!(id in LABELS)) throw new Error(`unknown column id: ${id}`);
  const header = { ...LABELS, ...labels };
  const scale = fontSize / FONT_SIZE;
  const W = Object.fromEntries(Object.entries(WIDTHS).map(([id, w]) => [id, w * scale]));
  const pitch = LINE * scale;
  const wrap = wrapPitch ?? pitch;

  const doc = new PDFDocument({
    size: 'A4', margin: 0, autoFirstPage: false, compress: true,
    info: { Title: 'Account Statement', CreationDate: new Date(Date.UTC(2026, 10, 30)) },
    ...(password ? { userPassword: password, ownerPassword: `${password}-owner`, pdfVersion: '1.7ext3' } : {}),
  });
  const done = collect(doc);
  const measure = (text, bold = false) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize).widthOfString(text);

  // Column left edges, in the requested order.
  const left = {};
  let x = PAGE.margin;
  for (const id of columnOrder) { left[id] = x; x += W[id]; }
  const pageWidth = Math.max(PAGE.width, x + PAGE.margin);
  const right = (id) => left[id] + W[id] - CELL_PAD;
  const cellX = (id, text, bold) => (amountAlign === 'right' && AMOUNT_COLS.has(id)
    ? right(id) - measure(text, bold) : left[id] + CELL_PAD);

  /** @type {(Item & {bold: boolean})[]} */
  const plan = [];
  let page = 1;
  let y = TOP;
  const put = (px, text, bold = false) => plan.push({ page, x: round(px), y: round(y), w: round(measure(text, bold)), text, bold });
  const headerX = (id) => {
    const label = header[id];
    if (headerAlign === 'left') return left[id] + CELL_PAD;
    if (headerAlign === 'right') return AMOUNT_COLS.has(id) ? right(id) - measure(label, true) : left[id] + CELL_PAD;
    if (headerAlign === 'center') return left[id] + (W[id] - measure(label, true)) / 2;
    return cellX(id, label, true);
  };

  if (preamble) {
    const { opening, debits, credits, closing } = summary(rows);
    put(PAGE.margin, 'Account Statement', true); y += LINE * 1.5;
    put(PAGE.margin, 'Account Details', true); y += LINE;
    for (const [k, v] of [['Account Name', 'MR TEST USER'], ['Address', '12 FAKE STREET, SAMPLE NAGAR'],
      ['Account Number', '00000012345678'], ['Branch', 'SAMPLE BRANCH'], ['IFS Code', 'TEST0001234'],
      ['Statement Period', '01-11-2026 to 30-11-2026']]) {
      put(PAGE.margin, `${k} :`); put(PREAMBLE_VALUE_X, v); y += LINE;
    }
    y += LINE * 0.5;
    put(PAGE.margin, 'Account Summary', true); y += LINE;
    for (const [k, v] of [['Opening Balance', opening], ['Total Debits', debits], ['Total Credits', credits],
      ['Closing Balance', closing]]) {
      put(PAGE.margin, `${k} :`); put(PREAMBLE_VALUE_X, v); y += LINE;
    }
    y += LINE;
  }

  const drawHeader = () => {
    for (const id of columnOrder) put(headerX(id), header[id], true);
    y += pitch;
  };
  drawHeader();
  let linesOnPage = 0;
  const newLine = () => {
    if (linesOnPage >= rowsPerPage || y > BOTTOM) {
      page++; y = TOP; linesOnPage = 0;
      if (repeatHeader) drawHeader();
    }
    linesOnPage++;
  };

  const fits = (id, text) => {
    if (measure(text) > W[id] - 2 * CELL_PAD) {
      throw new Error(`"${text}" is too wide for the ${id} column; use wrapEvery or shorter text`);
    }
  };
  for (const row of rows) {
    const chunks = wrapEvery ? split(row.details, wrapEvery) : [row.details];
    newLine();
    for (const id of columnOrder) {
      const text = id === 'details' ? chunks[0] : (row[id] ?? '');
      if (!text) continue;
      fits(id, text);
      put(cellX(id, text), text);
    }
    const more = columnOrder.includes('details') ? chunks.slice(1) : [];
    y += more.length ? wrap : pitch;
    more.forEach((chunk, k) => {
      fits('details', chunk);
      newLine();
      put(left.details + CELL_PAD, chunk);
      if (k === 0 && row.refCont && columnOrder.includes('ref')) { fits('ref', row.refCont); put(left.ref + CELL_PAD, row.refCont); }
      y += k < more.length - 1 ? wrap : pitch;
    });
  }

  if (footer) {
    const pages = page;
    for (page = 1; page <= pages; page++) {
      y = PAGE.height - 30;
      put(PAGE.margin, 'This is a computer generated statement and does not require a signature.');
      put(pageWidth - PAGE.margin - measure(`Page ${page} of ${pages}`), `Page ${page} of ${pages}`);
    }
  }

  // Draw the plan, page by page.
  const pageCount = Math.max(...plan.map((p) => p.page));
  for (let p = 1; p <= pageCount; p++) {
    doc.addPage({ size: pageWidth > PAGE.width ? [pageWidth, PAGE.height] : 'A4', margin: 0 });
    for (const it of plan.filter((i) => i.page === p)) {
      doc.font(it.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fontSize)
        .text(it.text, it.x, it.y, { lineBreak: false, baseline: 'alphabetic' });
    }
  }
  doc.end();
  const pdf = await done;
  const items = plan
    .map(({ page: pg, x: px, y: py, w, text }) => ({ page: pg, x: px, y: py, w, text }))
    .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  return { pdf, items };
}

/** Narration split into fixed-size chunks (trimmed; a chunk of only spaces is dropped). */
function split(text, n) {
  const out = [];
  for (let i = 0; i < text.length; i += n) {
    const c = text.slice(i, i + n).trim();
    if (c) out.push(c);
  }
  return out.length ? out : [''];
}

const paise = (s) => (s ? Math.round(Number(s.replace(/,/g, '')) * 100) : 0);
const rupees = (p) => {
  const [int, dec] = (Math.abs(p) / 100).toFixed(2).split('.');
  const grouped = int.length > 3 ? `${int.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${int.slice(-3)}` : int;
  return `${p < 0 ? '-' : ''}${grouped}.${dec}`;
};

/** Opening/closing balance and totals implied by the rows (Indian digit grouping). */
function summary(rows) {
  const debits = rows.reduce((s, r) => s + paise(r.debit), 0);
  const credits = rows.reduce((s, r) => s + paise(r.credit), 0);
  const first = rows[0];
  const opening = first ? paise(first.balance) + paise(first.debit) - paise(first.credit) : 0;
  const closing = rows.length ? paise(rows[rows.length - 1].balance) : 0;
  return { opening: rupees(opening), debits: rupees(debits), credits: rupees(credits), closing: rupees(closing) };
}

function collect(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
  });
}

const round = (n) => Math.round(n * 100) / 100;
