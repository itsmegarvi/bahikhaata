// The Add screen's entry form: amount, category chips, subcategory chips, date, note,
// merchant, shared toggle, Save. The same form edits an existing expense (startEdit).
// Common path from app open: type the amount, tap a category, tap a subcategory, tap Save.
import { addExpense, listenCategories, listenMember, listenSubcategories, updateExpense } from '../db.js';
import { todayLocal } from '../dates.js';
import { formatRupees } from '../money.js';
import { expenseFormToInput, expenseToFormValues } from '../expense-form.js';
import { $, esc, reportError, safeColor, toast } from '../ui.js';

const KIND_ORDER = { expense: 0, income: 1, transfer: 2 };

/**
 * @param {{hid: string, user: {uid: string}}} session
 * @param {{onCatalog?: (c: {categories: Map<string, object>, subcategories: Map<string, object>}) => void}} hooks
 */
export function mountEntry(session, { onCatalog } = {}) {
  const { hid } = session;
  const uid = session.user.uid;
  const form = $('#entryForm');
  const el = {
    title: $('#entryTitle'), amount: $('#amount'), amountError: $('#amountError'),
    cats: $('#catChips'), catError: $('#catError'), subs: $('#subChips'),
    date: $('#entryDate'), dateError: $('#dateError'), note: $('#entryNote'), merchant: $('#entryMerchant'),
    shared: $('#entryShared'), save: $('#saveBtn'), cancel: $('#cancelEditBtn'),
  };
  const state = {
    categories: new Map(), subcategories: new Map(), usage: new Map(),
    defaultShared: false, categoryId: null, subcategoryId: null, editing: null,
  };

  /* ---------- rendering ---------- */

  // Re-rendering a chip group replaces its buttons; keep keyboard focus on the same chip.
  function keepFocus(container, attr, render) {
    const focused = container.contains(document.activeElement) ? document.activeElement.getAttribute(attr) : null;
    render();
    if (focused !== null) container.querySelector(`[${attr}="${CSS.escape(focused)}"]`)?.focus();
  }

  // Most-used first (from your own expenses), then by name; expense kinds before income and
  // transfer, so the common case stays at the top. Archived ones only when already picked.
  const byUse = (a, b) => (state.usage.get(b.id) || 0) - (state.usage.get(a.id) || 0) || a.name.localeCompare(b.name);

  function renderCategories() {
    const cats = [...state.categories.values()]
      .filter((c) => !c.archived || c.id === state.categoryId)
      .sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || byUse(a, b));
    let html = '';
    let lastKind = null;
    for (const c of cats) {
      // Income and transfer start a new line after the expense categories.
      if (lastKind === 'expense' && c.kind !== 'expense') html += '<span class="chip-sep" aria-hidden="true"></span>';
      lastKind = c.kind;
      html += `<button type="button" class="chip" data-cat="${esc(c.id)}" aria-pressed="${c.id === state.categoryId}" style="--c:${safeColor(c.color)}">`
        + `${c.icon ? `<span aria-hidden="true">${esc(c.icon)}</span>` : ''}${esc(c.name)}</button>`;
    }
    keepFocus(el.cats, 'data-cat', () => { el.cats.innerHTML = html || '<span class="muted tiny">Loading categories…</span>'; });
    renderSubcategories();
  }

  function renderSubcategories() {
    const subs = state.categoryId
      ? [...state.subcategories.values()]
        .filter((s) => s.categoryId === state.categoryId && (!s.archived || s.id === state.subcategoryId))
        .sort(byUse)
      : [];
    keepFocus(el.subs, 'data-sub', () => { el.subs.innerHTML = subs.map((s) => `<button type="button" class="chip sub" data-sub="${esc(s.id)}" aria-pressed="${s.id === state.subcategoryId}">${esc(s.name)}</button>`).join(''); });
    el.subs.classList.toggle('hidden', subs.length === 0);
  }

  function showErrors(errors = {}) {
    for (const [key, node, input] of [['amount', el.amountError, el.amount], ['category', el.catError, null], ['date', el.dateError, el.date]]) {
      node.textContent = errors[key] || '';
      node.classList.toggle('hidden', !errors[key]);
      if (input) input.setAttribute('aria-invalid', String(!!errors[key]));
    }
  }

  /* ---------- form state ---------- */

  function reset() {
    state.editing = null;
    state.categoryId = null;
    state.subcategoryId = null;
    form.reset();
    el.date.value = todayLocal();
    el.shared.checked = state.defaultShared;
    el.title.textContent = 'Add';
    el.save.textContent = 'Save';
    el.cancel.classList.add('hidden');
    form.classList.remove('editing');
    showErrors();
    renderCategories();
  }

  function startEdit(row) {
    const v = expenseToFormValues(row);
    state.editing = row;
    state.categoryId = v.categoryId;
    state.subcategoryId = v.subcategoryId;
    el.amount.value = v.amount;
    el.date.value = v.date;
    el.note.value = v.note;
    el.merchant.value = v.merchant;
    el.shared.checked = v.shared;
    el.title.textContent = 'Edit expense';
    el.save.textContent = 'Save changes';
    el.cancel.classList.remove('hidden');
    form.classList.add('editing');
    showErrors();
    renderCategories();
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
    el.amount.focus({ preventScroll: true });
  }

  function readForm() {
    const cat = state.categories.get(state.categoryId);
    return {
      amount: el.amount.value,
      categoryId: cat ? cat.id : null,
      categoryKind: cat?.kind,
      subcategoryId: state.subcategoryId,
      date: el.date.value,
      note: el.note.value,
      merchant: el.merchant.value,
      shared: el.shared.checked,
    };
  }

  function onSubmit(ev) {
    ev.preventDefault();
    const editing = state.editing;
    const res = expenseFormToInput(readForm(), { forUpdate: !!editing, original: editing });
    showErrors(res.ok ? {} : res.errors);
    if (!res.ok) {
      if (res.errors.amount) el.amount.focus();
      else if (res.errors.date) el.date.focus();
      return;
    }
    const cat = state.categories.get(res.input.categoryId);
    // Not awaited: the write lands in the local cache at once (the list updates immediately,
    // offline too) and the promise settles only when the server confirms.
    if (editing) {
      updateExpense(hid, editing.id, res.input).catch(reportError('Could not save the changes'));
      toast('Changes saved');
    } else {
      addExpense(hid, res.input, uid).catch(reportError('Could not save the expense'));
      toast(`Saved ${formatRupees(res.input.amountPaise)} · ${cat?.name || 'expense'}`);
    }
    reset();
    el.amount.focus();
  }

  /* ---------- events ---------- */

  const onCatClick = (ev) => {
    const b = ev.target.closest('[data-cat]');
    if (!b) return;
    const id = b.dataset.cat;
    if (state.categoryId !== id) state.subcategoryId = null;
    state.categoryId = state.categoryId === id ? null : id;
    if (state.categoryId) showErrors({ ...currentErrors(), category: undefined });
    renderCategories();
  };
  const onSubClick = (ev) => {
    const b = ev.target.closest('[data-sub]');
    if (!b) return;
    state.subcategoryId = state.subcategoryId === b.dataset.sub ? null : b.dataset.sub;
    renderSubcategories();
  };
  const currentErrors = () => ({
    amount: el.amountError.textContent || undefined,
    category: el.catError.textContent || undefined,
    date: el.dateError.textContent || undefined,
  });
  const onCancel = () => { reset(); toast('Edit cancelled'); };
  const onAmountInput = () => { if (el.amountError.textContent) showErrors({ ...currentErrors(), amount: undefined }); };

  form.addEventListener('submit', onSubmit);
  el.cats.addEventListener('click', onCatClick);
  el.subs.addEventListener('click', onSubClick);
  el.cancel.addEventListener('click', onCancel);
  el.amount.addEventListener('input', onAmountInput);

  /* ---------- data ---------- */

  const emitCatalog = () => onCatalog?.({ categories: state.categories, subcategories: state.subcategories });
  const toMap = (rows) => new Map(rows.map((r) => [r.id, r]));
  const listenError = (what) => (err) => toast(`Could not load ${what} (${err.code || err.message})`);
  const unsubs = [
    listenCategories(hid, (rows) => { state.categories = toMap(rows); renderCategories(); emitCatalog(); }, listenError('categories')),
    listenSubcategories(hid, (rows) => { state.subcategories = toMap(rows); renderSubcategories(); emitCatalog(); }, listenError('subcategories')),
    listenMember(hid, uid, (m) => {
      const next = m?.defaultVisibility === 'shared';
      // Follow the member default only while the user has not touched a fresh form.
      if (!state.editing && el.shared.checked === state.defaultShared) el.shared.checked = next;
      state.defaultShared = next;
    }, listenError('your settings')),
  ];

  reset();

  return {
    startEdit,
    focus: () => el.amount.focus(),
    // Usage counts for chip order, from the user's own expenses.
    setRows(rows) {
      const usage = new Map();
      for (const r of rows) {
        if (r.ownerUid !== uid) continue;
        for (const k of [r.categoryId, r.subcategoryId]) if (k) usage.set(k, (usage.get(k) || 0) + 1);
      }
      state.usage = usage;
      renderCategories();
    },
    // The row being edited was deleted: drop out of edit mode.
    forget(id) { if (state.editing?.id === id) reset(); },
    unmount() {
      for (const u of unsubs) u();
      form.removeEventListener('submit', onSubmit);
      el.cats.removeEventListener('click', onCatClick);
      el.subs.removeEventListener('click', onSubClick);
      el.cancel.removeEventListener('click', onCancel);
      el.amount.removeEventListener('input', onAmountInput);
      state.categories = new Map(); // never show this household's chips to the next user
      state.subcategories = new Map();
      reset();
    },
  };
}
