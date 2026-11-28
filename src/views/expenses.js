// The Add screen's recent-expenses list: your own expenses plus anything shared with the
// household, newest first. Your own rows can be edited (in the entry form) and deleted, with
// an Undo toast like Shelfmark's logs. Rows other members shared are read-only.
import { deleteExpense, listenExpenses, restoreExpense } from '../db.js';
import { todayLocal } from '../dates.js';
import { formatRupees } from '../money.js';
import { $, esc, reportError, safeColor, toast } from '../ui.js';

const LIMIT = 30;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function dateLabel(iso) {
  const today = todayLocal();
  const [y, m, d] = iso.split('-').map(Number);
  if (iso === today) return 'Today';
  if (iso === todayLocal(new Date(Date.now() - 864e5))) return 'Yesterday';
  return `${d} ${MONTHS[m - 1]}${String(y) === today.slice(0, 4) ? '' : ` ${y}`}`;
}

const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt || 0) - (a.createdAt || 0));

/**
 * @param {{hid: string, user: {uid: string}}} session
 * @param {{onEdit: (row: object) => void, onRows?: (rows: object[]) => void, onDeleted?: (id: string) => void}} hooks
 */
export function mountExpenses(session, { onEdit, onRows, onDeleted }) {
  const { hid } = session;
  const uid = session.user.uid;
  const list = $('#recentList');
  const empty = $('#recentEmpty');
  const more = $('#recentMore');
  let mine = [];
  let shared = [];
  let rows = new Map();
  let catalog = { categories: new Map(), subcategories: new Map() };

  function rowHtml(r) {
    const cat = catalog.categories.get(r.categoryId);
    const sub = catalog.subcategories.get(r.subcategoryId);
    const own = r.ownerUid === uid;
    const title = [cat?.name || 'Uncategorised', sub?.name].filter(Boolean).join(' · ');
    const details = [dateLabel(r.date), r.merchant, r.note].filter(Boolean).map(esc).join(' · ');
    const badges = [
      r.type !== 'expense' ? `<span class="badge">${r.type === 'income' ? 'Income' : 'Transfer'}</span>` : '',
      r.visibility === 'shared' ? `<span class="badge">${own ? 'Shared' : 'Shared with you'}</span>` : '',
    ].join('');
    const actions = own
      ? `<div class="exp-actions"><button type="button" class="link" data-edit>Edit</button><button type="button" class="link danger" data-del>Delete</button></div>`
      : '';
    return `<li class="exp" data-id="${esc(r.id)}">
      <span class="exp-icon" style="--c:${safeColor(cat?.color)}" aria-hidden="true">${esc(cat?.icon || '•')}</span>
      <div class="exp-main">
        <div class="exp-title">${esc(title)}</div>
        <div class="exp-sub">${details}${badges}</div>
      </div>
      <div class="exp-right">
        <div class="exp-amt ${esc(r.type)}">${r.type === 'income' ? '+' : ''}${esc(formatRupees(r.amountPaise))}</div>
        ${actions}
      </div>
    </li>`;
  }

  function render() {
    const sorted = [...rows.values()].sort(newestFirst);
    list.innerHTML = sorted.slice(0, LIMIT).map(rowHtml).join('');
    empty.classList.toggle('hidden', sorted.length > 0);
    more.classList.toggle('hidden', sorted.length <= LIMIT);
  }

  function merge() {
    rows = new Map([...shared, ...mine].map((r) => [r.id, r]));
    render();
    onRows?.([...rows.values()]);
  }

  function remove(row) {
    // Not awaited (see reportError); the row leaves the list from the local cache at once.
    deleteExpense(hid, row.id, row.source).catch(reportError('Could not delete'));
    onDeleted?.(row.id);
    toast(`Deleted ${formatRupees(row.amountPaise)}`, {
      label: 'Undo',
      fn: () => restoreExpense(hid, row).catch(reportError('Could not undo')),
    });
  }

  const onClick = (ev) => {
    const li = ev.target.closest('li[data-id]');
    const row = li && rows.get(li.dataset.id);
    if (!row || row.ownerUid !== uid) return;
    if (ev.target.closest('[data-del]')) remove(row);
    else if (ev.target.closest('[data-edit]')) onEdit(row);
  };
  list.addEventListener('click', onClick);

  const listenError = (err) => toast(`Could not load expenses (${err.code || err.message})`);
  const unsubs = [
    listenExpenses(hid, 'mine', uid, (r) => { mine = r; merge(); }, listenError),
    listenExpenses(hid, 'shared', uid, (r) => { shared = r; merge(); }, listenError),
  ];

  return {
    setCatalog(c) { catalog = c; render(); },
    unmount() {
      for (const u of unsubs) u();
      list.removeEventListener('click', onClick);
      list.innerHTML = '';
    },
  };
}
