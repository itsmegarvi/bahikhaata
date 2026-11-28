// Import tab: pick a statement (PDF, CSV, XLSX/XLS), read it on this device, preview with review
// flags, then save the confirmed rows. DOM glue only: parsing, dedupe, rules and the final row
// decisions live in src/import/session.js, writes in src/import/commit.js.
//
// Privacy: the file and everything parsed from it stay in this page's memory. Nothing here makes
// a network call except saving the confirmed rows (and rules) to the caller's own household.
// A PDF password lives only in the prompt's input until pdf.js takes it; it is never stored,
// logged or shown. pdf.js and SheetJS are loaded only when a file is picked.
import { $, esc, safeColor, toast } from '../ui.js';
import { formatRupees, parseAmount } from '../money.js';
import {
  importKeysOf, listenCategories, listenMember, listenSubcategories, loadOwnExpenses, loadRules, saveRule,
} from '../db.js';
import { extractItems, PdfPasswordError } from '../import/pdfItems.js';
import { parseStatementItems } from '../import/tableParser.js';
import { layoutDiagnostic } from '../import/diagnostic.js';
import { loadSheetJs, matricesFromFile } from '../import/sheet.js';
import { commitImport } from '../import/commit.js';
import { balanceMessage } from '../import/balance.js';
import {
  buildPreview, defaultCategoryFor, fileKind, finalRows, hasTable, matrixWithMapping, parseSheets, previewDiffers, ruleFromRow,
} from '../import/session.js';

const COLS = [['date', 'Date'], ['details', 'Details'], ['debit', 'Debit'], ['credit', 'Credit'], ['balance', 'Balance'], ['ref', 'Ref']];
const KIND_LABEL = { expense: 'Expense categories', income: 'Income', transfer: 'Transfer (not counted)' };
const PROBLEM_WORDS = { date: 'fix the date', amount: 'enter the amount', category: 'pick a category' };

export function mountImport(session) {
  const { hid } = session;
  const uid = session.user.uid;
  const root = $('#importRoot');
  root.innerHTML = `
    <div class="card" id="impPick">
      <p class="muted">Import a bank statement (SBI PDF, or a CSV/Excel export). The file is read on this device and never uploaded. Nothing is saved until you check the preview and tap Import.</p>
      <label class="btn primary" for="impFile">Choose statement file</label>
      <input id="impFile" class="visually-hidden" type="file" accept=".pdf,.csv,.tsv,.txt,.xlsx,.xls,application/pdf,text/csv">
      <p id="impStatus" class="tiny muted" role="status" aria-live="polite"></p>
    </div>
    <form id="impPw" class="card hidden" autocomplete="off" novalidate>
      <label for="impPwInput" id="impPwLabel"><strong>Enter the PDF password</strong></label>
      <p class="tiny muted">Used only to open the file on this device. It is not saved.</p>
      <input id="impPwInput" class="imp-input" type="password" autocomplete="off" spellcheck="false">
      <div class="row gap actions">
        <button class="btn primary" type="submit">Open</button>
        <button class="btn" type="button" id="impPwCancel">Cancel</button>
      </div>
    </form>
    <div id="impMap" class="hidden"></div>
    <div id="impPreview" class="hidden"></div>
    <details id="impDiag" class="card hidden">
      <summary>Why didn't my PDF parse?</summary>
      <p class="tiny muted">This shows only where text sits on each page: every digit is replaced by 9 and every letter by a, so no amounts, names or account numbers are in it. You can copy it and share it to get the parser fixed.</p>
      <button class="btn small" type="button" id="impDiagCopy">Copy</button>
      <pre id="impDiagText" class="imp-diag"></pre>
    </details>`;

  const el = {
    file: $('#impFile'), status: $('#impStatus'), pw: $('#impPw'), pwLabel: $('#impPwLabel'),
    pwInput: $('#impPwInput'), pwCancel: $('#impPwCancel'), map: $('#impMap'), preview: $('#impPreview'),
    diag: $('#impDiag'), diagText: $('#impDiagText'), diagCopy: $('#impDiagCopy'),
  };

  const st = {
    run: 0, // bumps on every new file, so a slow earlier parse cannot overwrite a newer one
    fileName: '', kind: null, items: null, matrices: null, parsed: null, model: null, out: null,
    edits: new Map(), includeEdge: new Set(), opening: null, rules: [], own: [], notice: '',
    categories: [], subcategories: [], visibility: 'private', committing: false,
    pdfMap: {}, pdfCol: 'date', sheetMap: {}, sheetIndex: 0, pwResolve: null,
  };

  const status = (msg) => { el.status.textContent = msg; };
  const show = (part) => {
    el.map.classList.toggle('hidden', part !== 'map');
    el.preview.classList.toggle('hidden', part !== 'preview');
    el.diag.classList.toggle('hidden', !(part === 'map' && st.kind === 'pdf'));
  };

  /* ---------------- catalog ---------------- */

  const unsubs = [
    listenCategories(hid, (c) => { st.categories = c; if (st.model) renderPreview(); }, (e) => toast(`Could not load categories (${e.code || e.message})`)),
    listenSubcategories(hid, (s) => { st.subcategories = s; if (st.model) renderPreview(); }, () => {}),
    listenMember(hid, uid, (m) => { st.visibility = m?.defaultVisibility === 'shared' ? 'shared' : 'private'; }, () => {}),
  ];
  const catById = (id) => st.categories.find((c) => c.id === id);
  const activeCats = () => st.categories.filter((c) => !c.archived)
    .sort((a, b) => ['expense', 'income', 'transfer'].indexOf(a.kind) - ['expense', 'income', 'transfer'].indexOf(b.kind) || a.name.localeCompare(b.name));

  /* ---------------- password prompt ---------------- */

  function askPassword(retry) {
    return new Promise((resolve) => {
      st.pwResolve = resolve;
      el.pwLabel.innerHTML = retry ? '<strong>Wrong password, try again</strong>' : '<strong>Enter the PDF password</strong>';
      el.pw.classList.remove('hidden');
      el.pwInput.value = '';
      el.pwInput.focus();
    });
  }
  function finishPassword(value) {
    const resolve = st.pwResolve;
    st.pwResolve = null;
    el.pwInput.value = '';
    el.pw.classList.add('hidden');
    resolve?.(value);
  }
  el.pw.addEventListener('submit', (ev) => { ev.preventDefault(); finishPassword(el.pwInput.value); });
  el.pwCancel.addEventListener('click', () => finishPassword(null));

  /* ---------------- reading a file ---------------- */

  function reset() {
    if (st.pwResolve) finishPassword(null);
    Object.assign(st, { notice: '', kind: null, items: null, matrices: null, parsed: null, model: null, out: null,
      edits: new Map(), includeEdge: new Set(), opening: null, pdfMap: {}, sheetMap: {}, sheetIndex: 0 });
    el.map.innerHTML = '';
    el.preview.innerHTML = '';
    el.diagText.textContent = '';
    el.diag.open = false;
    show(null);
  }

  async function onFile(file) {
    reset();
    const run = ++st.run;
    st.fileName = file.name;
    status(`Reading ${file.name}…`);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const kind = fileKind(file.name, bytes);
      if (!kind) { status('That file is not a PDF, CSV, text or Excel statement.'); return; }
      st.kind = kind;
      let parsed;
      if (kind === 'pdf') {
        let asks = 0;
        const items = await extractItems(bytes, () => askPassword(asks++ > 0));
        if (run !== st.run) return;
        st.items = items;
        parsed = parseStatementItems(items);
      } else {
        const XLSX = await loadSheetJs();
        if (run !== st.run) return;
        st.matrices = matricesFromFile(XLSX, bytes, kind);
        if (!hasTable(st.matrices)) {
          status('No table found in this file. Download the statement as PDF, CSV or Excel and try again.');
          return;
        }
        parsed = parseSheets(st.matrices);
        st.sheetIndex = parsed.sheet >= 0 ? parsed.sheet : biggestSheet(st.matrices);
      }
      status('Checking against your existing expenses…');
      const [rules, own] = await Promise.all([loadRules(hid, uid), loadOwnExpenses(hid, uid)]);
      if (run !== st.run) return;
      st.rules = rules;
      st.own = own;
      st.parsed = { rows: parsed.rows, headerFound: parsed.headerFound, override: false };
      await rebuild(run);
    } catch (e) {
      if (run !== st.run) return;
      if (e instanceof PdfPasswordError) {
        status(e.reason === 'cancelled' ? 'Cancelled. Choose the file again to retry.' : 'Too many wrong passwords. Choose the file again to retry.');
      } else {
        // Error codes only: a message could quote file content.
        status(`Could not read this file (${e?.code || e?.name || 'error'}).`);
      }
    } finally {
      el.file.value = ''; // picking the same file again fires change
    }
  }
  el.file.addEventListener('change', () => { const f = el.file.files?.[0]; if (f) onFile(f); });

  const biggestSheet = (ms) => ms.reduce((best, m, i) => (m.length > (ms[best]?.length ?? -1) ? i : best), 0);

  const buildModel = () => buildPreview({
    ...st.parsed,
    existing: importKeysOf(st.own),
    manual: st.own.filter((r) => r.source === 'manual' && !r.deleted),
    imported: st.own.filter((r) => r.refKey),
    rules: st.rules,
    opening: st.opening,
  });

  async function rebuild(run = st.run) {
    const model = await buildModel();
    if (run !== st.run) return;
    st.model = model;
    if (model.empty) { status(''); renderMapping(); return; }
    status('');
    renderPreview();
  }

  /* ---------------- column mapping (no table found) ---------------- */

  function renderMapping(note) {
    const intro = `<p><strong>No transactions found${st.parsed?.override ? ' with these columns' : ''}.</strong> ${
      st.kind === 'pdf'
        ? 'The transaction table header was not recognised. Pick a column below, then tap a piece of text in that column (its left edge marks where the column starts). Date, Balance and Debit or Credit are needed.'
        : 'The header row was not recognised. Choose what each column holds. Date and Debit or Credit are needed.'}</p>${note ? `<p class="error">${esc(note)}</p>` : ''}`;
    el.map.innerHTML = `<div class="card">${intro}${st.kind === 'pdf' ? pdfMapHtml() : sheetMapHtml()}</div>`;
    if (st.kind === 'pdf' && !el.diagText.textContent) el.diagText.textContent = layoutDiagnostic(st.items || []);
    show('map');
  }

  function pdfLines() {
    const items = [...(st.items || [])].sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const last = lines.at(-1);
      if (last && last.page === it.page && Math.abs(last.y - it.y) <= 3.5) last.items.push(it);
      else lines.push({ page: it.page, y: it.y, items: [it] });
    }
    return lines.slice(0, 120);
  }

  function pdfMapHtml() {
    const items = st.items || [];
    if (!items.length) return '<p class="muted">This PDF has no readable text (it may be a scanned image), so it cannot be imported.</p>';
    const width = Math.max(...items.map((i) => i.x + (i.w || i.text.length * 4)), 1);
    const pct = (x) => `${((x / width) * 100).toFixed(2)}%`;
    const chips = COLS.map(([id, label]) => `<button type="button" class="chip" data-col="${id}" aria-pressed="${st.pdfCol === id}">${label}${
      Number.isFinite(st.pdfMap[id]) ? ' ✓' : ''}</button>`).join('');
    const markers = Object.entries(st.pdfMap).map(([id, x]) => `<span class="imp-marker" style="left:${pct(x)}">${esc(COLS.find((c) => c[0] === id)[1])}</span>`).join('');
    const lines = pdfLines().map((l) => `<div class="imp-line">${l.items.map((it) => `<button type="button" class="imp-item" data-x="${it.x}" style="left:${pct(it.x)}">${esc(it.text)}</button>`).join('')}</div>`).join('');
    return `<div class="chips wrap" role="group" aria-label="Column to mark">${chips}</div>
      <div class="imp-canvas-wrap"><div class="imp-canvas"><div class="imp-markers">${markers}</div>${lines}</div></div>
      <div class="row gap actions"><button type="button" class="btn primary" data-act="map-parse">Read with these columns</button>
      <button type="button" class="btn" data-act="map-clear">Clear</button></div>`;
  }

  function sheetMapHtml() {
    const m = (st.matrices || [])[st.sheetIndex] || [];
    const rows = m.filter((r) => r.some((c) => String(c).trim())).slice(0, 15);
    const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
    if (!width) return '<p class="muted">This file has no data.</p>';
    const picker = (c) => `<select data-mapcol="${c}" aria-label="Column ${c + 1}"><option value="">Ignore</option>${
      COLS.map(([id, label]) => `<option value="${id}"${st.sheetMap[id] === c ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
    const sheets = (st.matrices || []).length > 1
      ? `<label class="tiny">Sheet <select data-act="sheet">${st.matrices.map((_, i) => `<option value="${i}"${i === st.sheetIndex ? ' selected' : ''}>${i + 1}</option>`).join('')}</select></label>` : '';
    return `${sheets}<div class="imp-table-wrap"><table class="imp-table"><thead><tr>${Array.from({ length: width }, (_, c) => `<th>${picker(c)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${Array.from({ length: width }, (_, c) => `<td>${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="row gap actions"><button type="button" class="btn primary" data-act="map-parse">Read with these columns</button></div>`;
  }

  el.map.addEventListener('click', async (ev) => {
    const col = ev.target.closest('[data-col]');
    if (col) { st.pdfCol = col.dataset.col; renderMapping(); return; }
    const item = ev.target.closest('.imp-item');
    if (item) {
      st.pdfMap[st.pdfCol] = Number(item.dataset.x);
      const next = COLS.find(([id]) => !Number.isFinite(st.pdfMap[id]));
      if (next) st.pdfCol = next[0];
      renderMapping();
      return;
    }
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'map-clear') { st.pdfMap = {}; st.pdfCol = 'date'; renderMapping(); }
    if (act === 'map-parse') {
      const parsed = st.kind === 'pdf'
        ? parseStatementItems(st.items || [], st.pdfMap)
        : matrixWithMapping(st.matrices[st.sheetIndex], st.sheetMap);
      if (!parsed.rows.length) { renderMapping('No rows with a date were found with these columns. Check the Date column.'); return; }
      st.parsed = { rows: parsed.rows, headerFound: false, override: true };
      await rebuild();
    }
  });
  el.map.addEventListener('change', (ev) => {
    const sel = ev.target.closest('[data-mapcol]');
    if (sel) {
      const c = Number(sel.dataset.mapcol);
      for (const [id, v] of Object.entries(st.sheetMap)) if (v === c) delete st.sheetMap[id];
      if (sel.value) st.sheetMap[sel.value] = c;
      renderMapping();
    }
    if (ev.target.matches('[data-act="sheet"]')) { st.sheetIndex = Number(ev.target.value); st.sheetMap = {}; renderMapping(); }
  });

  el.diagCopy.addEventListener('click', () => copyText(el.diagText.textContent));

  /* ---------------- preview ---------------- */

  const recompute = () => {
    st.out = finalRows(st.model, { edits: st.edits, categories: st.categories, includeEdge: st.includeEdge });
    return st.out;
  };
  const editOf = (idx) => st.edits.get(idx) || {};
  const setEdit = (idx, patch) => st.edits.set(idx, { ...editOf(idx), ...patch });

  function catOptions(selected) {
    let html = `<option value=""${selected ? '' : ' selected'}>Uncategorised</option>`;
    let kind = null;
    for (const c of activeCats()) {
      if (c.kind !== kind) { html += `${kind ? '</optgroup>' : ''}<optgroup label="${esc(KIND_LABEL[c.kind] || c.kind)}">`; kind = c.kind; }
      html += `<option value="${esc(c.id)}"${c.id === selected ? ' selected' : ''}>${esc(c.icon ? `${c.icon} ${c.name}` : c.name)}</option>`;
    }
    return `${html}${kind ? '</optgroup>' : ''}`;
  }

  function subSelect(it) {
    const subs = st.subcategories.filter((s) => s.categoryId === it.categoryId && (!s.archived || s.id === it.subcategoryId));
    if (!subs.length) return '';
    return `<select data-act="sub" aria-label="Subcategory"><option value="">No subcategory</option>${subs.map((s) => `<option value="${esc(s.id)}"${s.id === it.subcategoryId ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`;
  }

  const shortDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : d);

  function rowHtml(it) {
    const { row } = it;
    const t = row.txn;
    const e = editOf(row.idx);
    const blocked = it.include && it.problems.length > 0;
    const cls = ['imp-row', t.flags.length ? 'flagged' : '', blocked ? 'blocked' : '', it.include ? '' : 'excluded'].filter(Boolean).join(' ');
    const sign = it.type === 'income' ? '+' : it.type === 'transfer' ? '' : '−';
    const amount = it.amountPaise > 0 ? `${sign}${formatRupees(it.amountPaise)}` : '₹?';
    const title = row.merchant || t.details || '(no details)';
    const cat = catById(it.categoryId);
    const badges = [
      ...it.notes.map((n) => `<span class="imp-flag">${esc(n)}</span>`),
      it.type === 'transfer' ? '<span class="imp-flag soft">Transfer, not counted</span>' : '',
    ].join('');
    let ctrls = '';
    if (it.edge) {
      ctrls += `<label class="imp-check"><input type="checkbox" data-act="edge"${it.include ? ' checked' : ''}> Include anyway</label>`;
    }
    if (it.include) {
      if (row.merge) {
        const m = row.merge;
        const mc = catById(m.categoryId);
        ctrls += `<label class="imp-check"><input type="checkbox" data-act="merge"${it.merge ? ' checked' : ''}> Same as your ${esc(formatRupees(m.amountPaise))} ${esc(mc?.name || '')} entry on ${esc(shortDate(m.date))}${m.note ? ` (“${esc(m.note)}”)` : ''}: link it instead of adding a copy</label>`;
      }
      if (!it.merge) {
        ctrls += `<select data-act="cat" aria-label="Category"${it.uncategorised ? ' aria-invalid="true"' : ''}>${catOptions(cat && !cat.archived ? it.categoryId : '')}</select>${subSelect(it)}`;
      }
      if (it.problems.includes('date') || e.date !== undefined) {
        ctrls += `<label class="tiny">Date <input type="date" data-act="date" value="${esc(/^\d{4}-\d{2}-\d{2}$/.test(it.date) ? it.date : '')}"${it.problems.includes('date') ? ' aria-invalid="true"' : ''}></label>`;
      }
      if (it.problems.includes('amount') || e.amountPaise !== undefined) {
        ctrls += `<label class="tiny">Amount ₹ <input class="imp-amount" inputmode="decimal" data-act="amount" value="${it.amountPaise > 0 ? esc((it.amountPaise / 100).toFixed(2)) : ''}"${it.problems.includes('amount') ? ' aria-invalid="true"' : ''}></label>`;
      }
    }
    if (it.dup) ctrls += `<label class="imp-check"><input type="checkbox" data-act="include"${it.include ? ' checked' : ''}> Include anyway</label>`;
    else if (!it.edge) ctrls += `<label class="imp-check"><input type="checkbox" data-act="exclude"${it.include ? '' : ' checked'}> Skip this row</label>`;
    let rule = '';
    if (it.include && !it.merge && cat && !cat.archived) {
      const match = row.merchant || row.vpa;
      rule = match
        ? `<button type="button" class="link" data-act="rule">Always do this for ${esc(match)}</button>`
        : `<span class="tiny muted">Always do this for text</span> <input class="imp-ruletext" data-act="ruletext" value="${esc(e.ruleText ?? defaultRuleText(t.details))}" aria-label="Text to match"> <button type="button" class="link" data-act="rule">Save rule</button>`;
    }
    const problems = blocked ? `<p class="field-error">To import this row, ${it.problems.map((p) => PROBLEM_WORDS[p]).join(' and ')} (or skip it).</p>` : '';
    return `<li class="${cls}" data-idx="${row.idx}" data-edge="${it.edge ? 1 : 0}">
      <div class="imp-top"><span class="imp-date">${esc(shortDate(it.date))}</span><span class="exp-title">${esc(title)}</span><span class="exp-amt ${it.type}">${esc(amount)}</span></div>
      ${row.merchant ? `<div class="exp-sub">${esc(t.details)}</div>` : ''}
      ${badges ? `<div class="imp-flags">${badges}</div>` : ''}
      <div class="imp-ctrls">${ctrls}</div>${rule ? `<div class="imp-rule">${rule}</div>` : ''}${problems}
      ${cat && !it.merge ? `<span class="imp-swatch" style="background:${safeColor(cat.color)}" aria-hidden="true"></span>` : ''}
    </li>`;
  }

  const defaultRuleText = (details) => String(details || '').replace(/[^A-Za-z ]+/g, ' ').trim().split(/\s+/).slice(0, 2).join(' ');

  function summaryHtml() {
    const m = st.model;
    const { totals, canImport } = st.out;
    const order = m.order === 'desc' ? 'Newest first' : 'Oldest first';
    const balance = balanceMessage({ ok: m.ok, checked: m.checked ?? 0, total: m.totalRows, readable: m.readable ?? 0 });
    const closing = m.closingMatches === null
      ? 'Enter the opening balance to check the closing balance too.'
      : m.closingMatches ? 'Opening balance plus these transactions equals the closing balance.' : 'Opening balance plus these transactions does NOT equal the closing balance.';
    const parts = [
      `${totals.rows} row${totals.rows === 1 ? '' : 's'}`,
      `expenses ${formatRupees(totals.expensePaise)}`,
      `income ${formatRupees(totals.incomePaise)}`,
      `${totals.review} need${totals.review === 1 ? 's' : ''} review`,
    ];
    const blockedMsg = totals.blocked
      ? `<p class="error">${totals.blocked} row${totals.blocked === 1 ? '' : 's'} can't be imported yet${totals.uncategorised ? ` (${totals.uncategorised} uncategorised)` : ''}.</p>` : '';
    const n = st.out.toAdd.length;
    return `<div class="card imp-summary">
      ${st.notice ? `<p class="error imp-notice" role="alert">${esc(st.notice)}</p>` : ''}
      <h3>${esc(st.fileName)}</h3>
      <p>${esc(parts.join(' · '))}</p>
      <p class="tiny muted">${m.totalRows} rows in the file · ${m.skipped} already imported (skipped) · ${totals.excluded} skipped by you · ${esc(order)}${m.firstDate ? ` · ${esc(m.firstDate)} to ${esc(m.lastDate)}` : ''}</p>
      <p class="${balance.good ? 'imp-ok' : 'error'}">${esc(balance.text)}</p>
      <p class="tiny ${m.closingMatches === false ? 'error' : 'muted'}">${esc(closing)}</p>
      <form class="row gap imp-opening" data-act="opening-form">
        <label class="tiny" for="impOpening">Opening balance ₹</label>
        <input id="impOpening" class="imp-amount" inputmode="decimal" value="${st.opening === null ? '' : esc((st.opening / 100).toFixed(2))}">
        <button class="btn small" type="submit">Check</button>
      </form>
      ${blockedMsg}
      <div class="row gap wrap actions">
        ${totals.uncategorised ? `<button type="button" class="btn small" data-act="fill">Put ${totals.uncategorised} uncategorised in Other / Income / Transfer</button>` : ''}
        ${totals.blocked ? `<button type="button" class="btn small" data-act="skip-blocked">Skip rows that can't be imported</button>` : ''}
      </div>
      <p class="tiny muted">Rows are saved as ${st.visibility} expenses${st.visibility === 'private' ? ' (only you, and the household admin, can see them)' : ' (your default)'}.</p>
      <div class="row gap actions">
        <button type="button" class="btn primary grow" data-act="import"${canImport && !st.committing ? '' : ' disabled'}>${st.committing ? 'Saving…' : `Import ${n} row${n === 1 ? '' : 's'}`}</button>
        <button type="button" class="btn" data-act="cancel"${st.committing ? ' disabled' : ''}>Cancel</button>
      </div>
    </div>`;
  }

  function renderPreview() {
    if (!st.model || st.model.empty) return;
    recompute();
    const main = st.out.items.filter((i) => !i.edge);
    const edge = st.out.items.filter((i) => i.edge);
    el.preview.innerHTML = `<div id="impSummary">${summaryHtml()}</div>
      ${main.length ? `<div class="card"><ul class="exp-list imp-list">${main.map(rowHtml).join('')}</ul></div>`
        : '<div class="card"><p class="muted">Every row in this file is already imported. Nothing new to add.</p></div>'}
      ${edge.length ? `<details class="card imp-edge"${edge.some((i) => i.include) ? ' open' : ''}><summary>Already imported? Include anyway (${edge.length})</summary>
        <p class="tiny muted">These rows have no bank reference and fall on the statement's first or last day, so they look identical to rows you already imported. If the previous statement ended part-way through that day, they may be new: tick the ones that are.</p>
        <ul class="exp-list imp-list">${edge.map(rowHtml).join('')}</ul></details>` : ''}`;
    show('preview');
  }

  // Re-render one row and the summary (fast path for edits on long statements).
  function refreshRow(idx, isEdge) {
    recompute();
    const it = st.out.items.find((i) => i.row.idx === idx && i.edge === isEdge);
    const li = el.preview.querySelector(`li[data-idx="${idx}"][data-edge="${isEdge ? 1 : 0}"]`);
    if (it && li) {
      const focusAct = li.contains(document.activeElement) ? document.activeElement.dataset.act : null;
      li.outerHTML = rowHtml(it);
      if (focusAct) el.preview.querySelector(`li[data-idx="${idx}"][data-edge="${isEdge ? 1 : 0}"] [data-act="${focusAct}"]`)?.focus();
    }
    $('#impSummary').innerHTML = summaryHtml();
  }

  el.preview.addEventListener('change', (ev) => {
    const li = ev.target.closest('li[data-idx]');
    if (!li) return;
    const idx = Number(li.dataset.idx);
    const isEdge = li.dataset.edge === '1';
    const act = ev.target.dataset.act;
    if (act === 'cat') setEdit(idx, { categoryId: ev.target.value || '', subcategoryId: undefined });
    else if (act === 'sub') setEdit(idx, { categoryId: editOf(idx).categoryId ?? currentItem(idx, isEdge)?.categoryId, subcategoryId: ev.target.value || undefined });
    else if (act === 'date') setEdit(idx, { date: ev.target.value || '' });
    else if (act === 'amount') setEdit(idx, { amountPaise: parseAmount(ev.target.value)?.paise ?? 0 });
    else if (act === 'exclude') setEdit(idx, { exclude: ev.target.checked });
    else if (act === 'include') setEdit(idx, { exclude: !ev.target.checked });
    else if (act === 'merge') setEdit(idx, { merge: ev.target.checked });
    else if (act === 'edge') { if (ev.target.checked) st.includeEdge.add(idx); else st.includeEdge.delete(idx); }
    else if (act === 'ruletext') { setEdit(idx, { ruleText: ev.target.value }); return; }
    else return;
    refreshRow(idx, isEdge);
  });

  const currentItem = (idx, isEdge) => st.out?.items.find((i) => i.row.idx === idx && i.edge === isEdge);

  el.preview.addEventListener('submit', (ev) => {
    if (!ev.target.matches('[data-act="opening-form"]')) return;
    ev.preventDefault();
    const v = $('#impOpening').value.trim();
    const a = v ? parseAmount(v.replace(/^-/, '')) : null;
    if (v && !a) { toast('Enter the opening balance as a number, e.g. 12,345.67'); return; }
    st.opening = a ? (v.startsWith('-') ? -a.paise : a.paise) : null;
    rebuild();
  });

  el.preview.addEventListener('click', async (ev) => {
    const act = ev.target.closest('[data-act]')?.dataset.act;
    if (act === 'fill') {
      for (const it of st.out.items) {
        if (!it.include || !it.uncategorised) continue;
        const id = defaultCategoryFor(it.type, st.categories);
        if (id) setEdit(it.row.idx, { categoryId: id, subcategoryId: undefined });
      }
      renderPreview();
    } else if (act === 'skip-blocked') {
      for (const it of st.out.items) {
        if (it.include && it.problems.length) {
          if (it.edge) st.includeEdge.delete(it.row.idx);
          else setEdit(it.row.idx, { exclude: true });
        }
      }
      renderPreview();
    } else if (act === 'cancel') {
      reset();
      status('Import cancelled. Nothing was saved.');
    } else if (act === 'rule') {
      const li = ev.target.closest('li[data-idx]');
      await addRule(Number(li.dataset.idx), li.dataset.edge === '1', li.querySelector('[data-act="ruletext"]')?.value);
    } else if (act === 'import') {
      await doImport();
    }
  });

  async function addRule(idx, isEdge, text) {
    const it = currentItem(idx, isEdge);
    if (!it) return;
    const rule = ruleFromRow(it.row, it.categoryId, it.subcategoryId, st.categories, text);
    if (!rule) { toast('Type some text from the narration to match on.'); return; }
    try {
      st.rules = await saveRule(hid, uid, rule);
    } catch (e) {
      toast(`Could not save the rule (${e?.code || e?.message || 'error'})`);
      return;
    }
    await rebuild();
    const cat = catById(rule.categoryId);
    toast(`Rule saved: “${rule.match}” → ${cat?.name || 'category'}. Applied to this preview.`);
  }

  async function doImport() {
    if (st.committing || !st.out?.canImport) return;
    if (!navigator.onLine) { toast('Connect to the internet to import (the rows are saved to your household).'); return; }
    st.committing = true;
    st.notice = '';
    $('#impSummary').innerHTML = summaryHtml();
    // Refresh first: another tab or device may have imported this statement, linked a manual
    // entry, or added one since the preview was built. If anything the user confirmed changed,
    // show the new preview and ask again instead of saving.
    const confirmed = { model: st.model, out: st.out };
    let fresh;
    try {
      st.own = await loadOwnExpenses(hid, uid);
      const model = await buildModel();
      fresh = { model, out: finalRows(model, { edits: st.edits, categories: st.categories, includeEdge: st.includeEdge }) };
    } catch (e) {
      st.committing = false;
      toast(`Could not check for changes before importing (${e?.code || e?.name || 'error'})`);
      renderPreview();
      return;
    }
    if (previewDiffers(confirmed, fresh)) {
      st.committing = false;
      st.model = fresh.model;
      st.notice = 'The data changed while you were reviewing (rows were imported or entries changed elsewhere). Please check the preview and confirm again.';
      if (st.model.empty) { renderMapping(); return; }
      renderPreview();
      el.preview.scrollIntoView({ block: 'start' });
      return;
    }
    const { toAdd, merges } = fresh.out;
    try {
      await commitImport(hid, uid, st.fileName, toAdd, merges, { rowCount: st.model.totalRows, skippedDuplicates: st.model.skipped });
      const added = toAdd.length - merges.size;
      const name = st.fileName;
      reset();
      status(`Imported ${name}: ${added} new row${added === 1 ? '' : 's'}${merges.size ? `, ${merges.size} linked to entries you added by hand` : ''}.`);
      toast(`Imported ${toAdd.length} row${toAdd.length === 1 ? '' : 's'}`);
    } catch (e) {
      st.committing = false;
      // ImportCommitError says how many rows were saved; a re-import skips them and adds the rest.
      toast(e?.message || 'Could not import');
      status(e?.message || 'Could not import.');
      try { st.own = await loadOwnExpenses(hid, uid); await rebuild(); } catch { renderPreview(); }
      return;
    }
    st.committing = false;
  }

  return {
    unmount() {
      st.run++;
      if (st.pwResolve) finishPassword(null);
      for (const u of unsubs) u();
      root.innerHTML = '';
    },
  };
}

/** Copy text: the async clipboard API, else a hidden textarea and execCommand. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
    return;
  } catch {
    // Fall through: older browsers, or no clipboard permission.
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  toast(ok ? 'Copied' : 'Could not copy: select the text and copy it by hand');
}
