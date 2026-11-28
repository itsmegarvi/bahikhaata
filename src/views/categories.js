// Settings tab, Categories card (final review I5): every member can add, rename, archive and
// unarchive categories and subcategories (the rules let members create and update them; nothing
// is ever deleted). Archived items stay listed here, still show on old expenses, and are hidden
// from the Add chips and the import category pickers. Names are member-controlled: they reach
// the DOM through esc(); prompt() and confirm() show plain text.
import {
  archiveCategory, archiveSubcategory, listenCategories, listenSubcategories, renameCategory,
  renameSubcategory, saveCategory, saveSubcategory, unarchiveCategory, unarchiveSubcategory,
} from '../db.js';
import { catalogTree, checkName, KIND_LABEL, KINDS, NAME_MAX } from '../categories.js';
import { $, esc, reportError, safeColor, toast } from '../ui.js';

const NEW_ICON = '🏷️';
const NEW_COLOR = '#7a7f87';

/**
 * @param {{hid: string}} session
 * @returns {{unmount: () => void}}
 */
export function mountCategories(session) {
  const { hid } = session;
  const root = $('#settingsCategories');
  let cats = [];
  let subs = [];
  const open = new Set(); // category ids whose subcategories are shown

  root.innerHTML = `
    <div id="categoriesCard" class="card">
      <h3>Categories</h3>
      <p class="muted tiny">Shared by everyone in the household. Archiving hides a category or subcategory when adding expenses and importing; old expenses keep it.</p>
      <form id="catAddForm" class="invite-form" novalidate>
        <label for="catAddName">New category</label>
        <div class="row gap wrap">
          <input id="catAddName" type="text" maxlength="${NAME_MAX}" autocomplete="off" placeholder="e.g. Pets">
          <select id="catAddKind" aria-label="Kind">
            ${KINDS.map((k) => `<option value="${k}">${KIND_LABEL[k]}</option>`).join('')}
          </select>
          <button class="btn primary" type="submit">Add</button>
        </div>
        <p id="catMsg" class="note" role="status" aria-live="polite"></p>
      </form>
      <ul id="catList" class="people cat-list"></ul>
    </div>`;

  const list = $('#catList');
  const msg = $('#catMsg');
  const say = (text, isError) => { msg.textContent = text; msg.classList.toggle('error', Boolean(isError)); };

  function subRow(s) {
    return `<li class="cat-sub${s.archived ? ' archived' : ''}">
      <span class="grow">${esc(s.name || 'Unnamed')}${s.archived ? ' <span class="muted">(archived)</span>' : ''}</span>
      <button type="button" class="link" data-act="rename-sub" data-id="${esc(s.id)}">Rename</button>
      <button type="button" class="link" data-act="${s.archived ? 'unarchive-sub' : 'archive-sub'}" data-id="${esc(s.id)}">${s.archived ? 'Unarchive' : 'Archive'}</button>
    </li>`;
  }

  function render() {
    const tree = catalogTree(cats, subs);
    list.innerHTML = tree.length ? tree.map((c) => {
      const shown = open.has(c.id);
      return `<li class="cat-row${c.archived ? ' archived' : ''}" data-cat-row="${esc(c.id)}">
        <div class="row gap wrap cat-head">
          <span class="cat-dot" style="background:${safeColor(c.color)}" aria-hidden="true"></span>
          <span class="grow">${c.icon ? `${esc(c.icon)} ` : ''}${esc(c.name || 'Unnamed')}${c.archived ? ' <span class="muted">(archived)</span>' : ''}</span>
          <span class="badge">${esc(KIND_LABEL[c.kind] || 'Expense')}</span>
          <button type="button" class="link" data-act="toggle-subs" data-id="${esc(c.id)}" aria-expanded="${shown}">Subcategories (${c.subs.length})</button>
          <button type="button" class="link" data-act="rename-cat" data-id="${esc(c.id)}">Rename</button>
          <button type="button" class="link" data-act="${c.archived ? 'unarchive-cat' : 'archive-cat'}" data-id="${esc(c.id)}">${c.archived ? 'Unarchive' : 'Archive'}</button>
        </div>
        ${shown ? `<ul class="people cat-subs">${c.subs.map(subRow).join('') || '<li class="muted tiny">No subcategories yet.</li>'}</ul>
        <form class="row gap cat-sub-add" data-sub-form="${esc(c.id)}" novalidate>
          <input type="text" maxlength="${NAME_MAX}" autocomplete="off" placeholder="New subcategory" aria-label="New subcategory of ${esc(c.name || 'this category')}">
          <button class="btn" type="submit">Add</button>
        </form>` : ''}
      </li>`;
    }).join('') : '<li class="muted">No categories yet.</li>';
  }

  const fail = (what) => (e) => reportError(what)(e);

  $('#catAddForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = $('#catAddName');
    const check = checkName(input.value, cats);
    if (!check.ok) { say(check.error, true); return; }
    const kind = KINDS.includes($('#catAddKind').value) ? $('#catAddKind').value : 'expense';
    // Not awaited: the write lands in the local cache at once (offline too).
    saveCategory(hid, { name: check.name, kind, icon: NEW_ICON, color: NEW_COLOR }).catch(fail('Could not add the category'));
    say(`Added ${check.name}.`);
    input.value = '';
  });

  list.addEventListener('submit', (ev) => {
    const form = ev.target.closest('[data-sub-form]');
    if (!form) return;
    ev.preventDefault();
    const categoryId = form.dataset.subForm;
    const input = form.querySelector('input');
    const check = checkName(input.value, subs.filter((s) => s.categoryId === categoryId), { what: 'subcategory' });
    if (!check.ok) { toast(check.error); return; }
    saveSubcategory(hid, { categoryId, name: check.name }).catch(fail('Could not add the subcategory'));
    input.value = '';
  });

  list.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const { id } = b.dataset;
    const cat = cats.find((c) => c.id === id);
    const sub = subs.find((s) => s.id === id);
    switch (b.dataset.act) {
      case 'toggle-subs':
        if (open.has(id)) open.delete(id); else open.add(id);
        render();
        break;
      case 'rename-cat': {
        if (!cat) return;
        const next = prompt('New name for this category', cat.name || '');
        if (next === null) return;
        const check = checkName(next, cats, { selfId: id });
        if (!check.ok) { toast(check.error); return; }
        renameCategory(hid, id, check.name).catch(fail('Could not rename the category'));
        break;
      }
      case 'rename-sub': {
        if (!sub) return;
        const next = prompt('New name for this subcategory', sub.name || '');
        if (next === null) return;
        const check = checkName(next, subs.filter((s) => s.categoryId === sub.categoryId), { selfId: id, what: 'subcategory' });
        if (!check.ok) { toast(check.error); return; }
        renameSubcategory(hid, id, check.name).catch(fail('Could not rename the subcategory'));
        break;
      }
      case 'archive-cat':
        if (cat && confirm(`Archive ${cat.name || 'this category'}? It is hidden when adding expenses and importing. Old expenses keep it, and you can unarchive it here.`)) {
          archiveCategory(hid, id).catch(fail('Could not archive the category'));
        }
        break;
      case 'unarchive-cat':
        unarchiveCategory(hid, id).catch(fail('Could not unarchive the category'));
        break;
      case 'archive-sub':
        archiveSubcategory(hid, id).catch(fail('Could not archive the subcategory'));
        break;
      case 'unarchive-sub':
        unarchiveSubcategory(hid, id).catch(fail('Could not unarchive the subcategory'));
        break;
      default:
        break;
    }
  });

  const unsubs = [
    listenCategories(hid, (rows) => { cats = rows; render(); }, reportError('Could not load categories')),
    listenSubcategories(hid, (rows) => { subs = rows; render(); }, reportError('Could not load subcategories')),
  ];
  render();

  return {
    unmount() {
      for (const u of unsubs) u();
      root.replaceChildren();
    },
  };
}
