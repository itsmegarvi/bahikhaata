// Dashboard tab: period switcher, tiles, category donut with drill-down, spend bar chart and
// top merchants. All numbers come from the pure functions in ../aggregate.js. Expense and
// catalog listeners run only while the tab is showing, and each scope or tab change
// unsubscribes the previous listener first.
import { byCategory, compareToPrevious, series, topMerchants, totals } from '../aggregate.js';
import { destroyChart, onThemeChange, renderBar, renderDonut } from '../charts.js';
import { listenCategories, listenExpenses, listenSubcategories } from '../db.js';
import { periodRange, shiftPeriod, todayLocal } from '../dates.js';
import { formatRupees } from '../money.js';
import { $, esc, safeColor } from '../ui.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = MONTHS.map((m) => m.slice(0, 3));
const BAR_TITLE = { week: 'Spend per day', month: 'Spend per week', year: 'Spend per month' };
const SUB_PALETTE = ['#0f766e', '#2563eb', '#d97706', '#9333ea', '#dc2626', '#0891b2', '#65a30d', '#db2777'];
const NONE = '__none__'; // drill key for expenses with no category

const dmy = (iso) => `${Number(iso.slice(8))} ${SHORT[Number(iso.slice(5, 7)) - 1]}`;
function periodLabel(kind, anchor) {
  const r = periodRange(kind, anchor);
  if (kind === 'year') return r.start.slice(0, 4);
  if (kind === 'month') return `${MONTHS[Number(r.start.slice(5, 7)) - 1]} ${r.start.slice(0, 4)}`;
  return `${dmy(r.start)} – ${dmy(r.end)} ${r.end.slice(0, 4)}`;
}
const pct = (share) => `${(share * 100).toFixed(1)}%`;

/**
 * @param {{hid: string, role: string|null, user: {uid: string}}} session
 * @returns {{setActive: (active: boolean) => void, unmount: () => void}}
 */
export function mountDashboard(session) {
  const { hid } = session;
  const uid = session.user.uid;
  const isAdmin = session.role === 'admin';
  const root = document.querySelector('[data-screen="dashboard"]');

  const state = {
    scope: 'mine', kind: 'month', anchor: todayLocal(), drill: null,
    rows: [], loaded: false, error: '',
    categories: new Map(), subcategories: new Map(),
  };
  let lastToday = state.anchor;
  let active = false;
  let unsubs = [];
  let expensesUnsub = null;
  let gen = 0; // bumped on every (re)subscription and render, so late callbacks are ignored
  let renderGen = 0;
  let slices = []; // what the legend rows (and donut slices) currently stand for

  // The Everyone control exists only for the admin: it is created here, not hidden in the markup.
  if (isAdmin && !$('#dashScope [data-scope="everyone"]')) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.scope = 'everyone';
    b.setAttribute('aria-pressed', 'false');
    b.textContent = 'Everyone';
    $('#dashScope').appendChild(b);
  }

  /* ---------------- data ---------------- */

  const permissionText = (err) => (err?.code === 'permission-denied'
    ? 'You do not have access to these expenses.'
    : `Could not load expenses (${err?.code || err?.message || 'error'}).`);

  function subscribeExpenses() {
    expensesUnsub?.();
    expensesUnsub = null;
    const mine = ++gen;
    state.rows = [];
    state.loaded = false;
    state.error = '';
    try {
      expensesUnsub = listenExpenses(
        hid, state.scope, uid,
        (rows) => { if (mine === gen) { state.rows = rows; state.loaded = true; state.error = ''; render(); } },
        (err) => { if (mine === gen) { state.rows = []; state.loaded = true; state.error = permissionText(err); render(); } },
      );
    } catch (err) {
      state.loaded = true;
      state.error = permissionText(err);
    }
  }

  function subscribeAll() {
    subscribeExpenses();
    const catError = () => {};
    unsubs = [
      listenCategories(hid, (rows) => { state.categories = new Map(rows.map((r) => [r.id, r])); render(); }, catError),
      listenSubcategories(hid, (rows) => { state.subcategories = new Map(rows.map((r) => [r.id, r])); render(); }, catError),
    ];
  }

  function unsubscribeAll() {
    gen += 1;
    renderGen += 1;
    expensesUnsub?.();
    expensesUnsub = null;
    for (const u of unsubs) u();
    unsubs = [];
  }

  /* ---------------- rendering ---------------- */

  function catInfo(id) {
    if (id == null) return { name: 'Uncategorised', icon: '', color: 'var(--muted)', archived: false };
    const c = state.categories.get(id);
    return c
      ? { name: c.name || 'Unnamed', icon: c.icon || '', color: safeColor(c.color), archived: !!c.archived }
      : { name: 'Unknown category', icon: '', color: 'var(--muted)', archived: false };
  }
  function subName(id) {
    if (id == null) return 'No subcategory';
    const s = state.subcategories.get(id);
    if (!s) return 'Unknown subcategory';
    return `${s.name || 'Unnamed'}${s.archived ? ' (archived)' : ''}`;
  }
  const catLabel = (info) => `${info.icon ? `${info.icon} ` : ''}${info.name}${info.archived ? ' (archived)' : ''}`;

  function tile(label, value, sub = '', cls = '', subCls = '') {
    return `<div class="tile ${cls}"><p class="label">${esc(label)}</p><p class="value">${value}</p>${sub ? `<p class="sub ${subCls}">${sub}</p>` : ''}</div>`;
  }

  function legendRow({ index, color, name, paise, share, clickable }) {
    const inner = `<span class="swatch" style="background:${color}"></span><span class="name">${esc(name)}</span>`
      + `<span class="amt">${formatRupees(paise)}</span>${share == null ? '' : `<span class="pct">${pct(share)}</span>`}`;
    return clickable
      ? `<li><button type="button" class="item" data-slice="${index}">${inner}</button></li>`
      : `<li><div class="item">${inner}</div></li>`;
  }

  function render() {
    if (!active) return;
    const range = periodRange(state.kind, state.anchor);
    const today = todayLocal();
    const t = totals(state.rows, range, today);
    const cmp = compareToPrevious(state.rows, state.kind, state.anchor);
    const cats = byCategory(state.rows, range);
    const merchants = topMerchants(state.rows, range, 5);
    const hasSpend = t.count > 0;

    // Controls
    for (const b of root.querySelectorAll('[data-scope]')) b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope));
    for (const b of root.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === state.kind));
    $('#dashLabel').textContent = periodLabel(state.kind, state.anchor);
    $('#dashNext').disabled = range.end >= today;

    // Status line: error, loading or empty
    const status = $('#dashStatus');
    let message = '';
    if (state.error) message = state.error;
    else if (!state.loaded) message = 'Loading…';
    else if (!hasSpend) message = `No expenses in this ${state.kind}.`;
    status.textContent = message;
    status.classList.toggle('hidden', !message);
    status.classList.toggle('warn', !!state.error);

    // Tiles (zero values when there is nothing to show)
    let delta;
    if (cmp.deltaPct == null) {
      delta = tile('Vs previous', '–', cmp.previousPaise === 0 ? 'Nothing spent before' : '');
    } else {
      const up = cmp.deltaPct > 0;
      const sign = up ? '+' : '';
      delta = tile('Vs previous', `<span class="${up ? 'up' : cmp.deltaPct < 0 ? 'down' : ''}">${sign}${cmp.deltaPct.toFixed(1)}%</span>`, `Before: ${formatRupees(cmp.previousPaise)}`);
    }
    const top = cats[0];
    const topInfo = top && catInfo(top.categoryId);
    $('#dashTiles').innerHTML = [
      tile('Total spent', formatRupees(t.spentPaise), `${t.count} expense${t.count === 1 ? '' : 's'}`),
      tile('Daily average', formatRupees(t.dailyAvgPaise)),
      delta,
      tile('Biggest category', top ? esc(catLabel(topInfo)) : '–', top ? formatRupees(top.paise) : ''),
      tile('Income vs spend', formatRupees(t.incomePaise), `Spent ${formatRupees(t.spentPaise)}`, 'wide'),
    ].join('');

    renderCharts(range, cats, hasSpend);

    const merch = $('#dashMerchants');
    $('#dashMerchCard').classList.toggle('hidden', merchants.length === 0);
    merch.innerHTML = merchants.map((m) => `<li><div class="item"><span class="name">${esc(m.merchant)}<span class="muted tiny"> · ${m.count}×</span></span><span class="amt">${formatRupees(m.paise)}</span></div></li>`).join('');
  }

  function renderCharts(range, cats, hasSpend) {
    const myRender = ++renderGen;
    const stale = () => myRender !== renderGen;
    $('#dashCatCard').classList.toggle('hidden', !hasSpend);
    $('#dashBarCard').classList.toggle('hidden', !hasSpend);
    const donut = $('#dashDonut');
    const bar = $('#dashBar');
    if (!hasSpend) {
      destroyChart(donut);
      destroyChart(bar);
      slices = [];
      state.drill = null;
      return;
    }

    // Donut: categories, or the subcategories of the drilled category.
    let drilled = state.drill == null ? null : cats.find((c) => (c.categoryId ?? NONE) === state.drill);
    if (state.drill != null && !drilled) state.drill = null; // that category has nothing in this period
    $('#dashBack').classList.toggle('hidden', !drilled);
    if (drilled) {
      const info = catInfo(drilled.categoryId);
      $('#dashCatTitle').textContent = `${catLabel(info)} · ${formatRupees(drilled.paise)}`;
      slices = drilled.subs.map((s, i) => ({
        key: s.subcategoryId, label: subName(s.subcategoryId), paise: s.paise,
        share: s.paise / drilled.paise, color: SUB_PALETTE[i % SUB_PALETTE.length], drillable: false,
      }));
    } else {
      $('#dashCatTitle').textContent = 'By category';
      slices = cats.map((c) => {
        const info = catInfo(c.categoryId);
        return { key: c.categoryId ?? NONE, label: catLabel(info), paise: c.paise, share: c.share, color: info.color, drillable: true };
      });
    }
    $('#dashLegend').innerHTML = slices.map((s, i) => legendRow({ index: i, color: s.color, name: s.label, paise: s.paise, share: s.share, clickable: s.drillable })).join('');
    renderDonut(donut, slices, { onSelect: (i) => selectSlice(i), isStale: stale }).catch(chartFailed);
    renderBar(bar, series(state.rows, state.kind, state.anchor), { isStale: stale }).catch(chartFailed);
    $('#dashBarTitle').textContent = BAR_TITLE[state.kind];
  }

  function chartFailed() {
    $('#dashStatus').textContent = 'Charts could not load. Totals are still shown.';
    $('#dashStatus').classList.remove('hidden');
  }

  function selectSlice(i) {
    const s = slices[i];
    if (!s || !s.drillable) return;
    state.drill = s.key;
    render();
  }

  /* ---------------- events ---------------- */

  function setScope(scope) {
    if (scope === state.scope) return;
    if (scope === 'everyone' && !isAdmin) return; // defence in depth: members never get this scope
    if (scope !== 'mine' && scope !== 'shared' && scope !== 'everyone') return;
    state.scope = scope;
    state.drill = null;
    subscribeExpenses();
    render();
  }

  const onClick = (ev) => {
    const el = ev.target.closest('button');
    if (!el) return;
    if (el.dataset.scope) setScope(el.dataset.scope);
    else if (el.dataset.kind) { state.kind = el.dataset.kind; state.drill = null; render(); }
    else if (el.id === 'dashPrev') { state.anchor = shiftPeriod(state.kind, state.anchor, -1); state.drill = null; render(); }
    else if (el.id === 'dashNext' && !el.disabled) { state.anchor = shiftPeriod(state.kind, state.anchor, 1); state.drill = null; render(); }
    else if (el.id === 'dashBack') { state.drill = null; render(); }
    else if (el.dataset.slice !== undefined) selectSlice(Number(el.dataset.slice));
  };
  root.addEventListener('click', onClick);
  const offTheme = onThemeChange(() => render());

  return {
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on) {
        const today = todayLocal();
        if (state.anchor === lastToday) state.anchor = today; // untouched since last time: follow the clock
        lastToday = today;
        subscribeAll();
        render();
      } else {
        unsubscribeAll();
        destroyChart($('#dashDonut'));
        destroyChart($('#dashBar'));
      }
    },
    unmount() {
      active = false;
      unsubscribeAll();
      root.removeEventListener('click', onClick);
      offTheme();
      destroyChart($('#dashDonut'));
      destroyChart($('#dashBar'));
      $('#dashScope [data-scope="everyone"]')?.remove();
    },
  };
}
