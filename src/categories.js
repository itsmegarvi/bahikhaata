// Pure helpers for the Settings "Categories" card (src/views/categories.js), tested with node --test.

export const NAME_MAX = 40;
export const KINDS = ['expense', 'income', 'transfer'];
export const KIND_LABEL = { expense: 'Expense', income: 'Income', transfer: 'Transfer' };

const key = (s) => String(s ?? '').trim().toLowerCase();
const byName = (a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
const activeFirst = (a, b) => (Boolean(a.archived) - Boolean(b.archived)) || byName(a, b);

/**
 * Categories with their subcategories, active ones first (by name), archived ones after, so the
 * card lists everything (archived items still show for old data) in a stable order.
 * @param {{id: string, name: string, archived?: boolean}[]} categories
 * @param {{id: string, categoryId: string, name: string, archived?: boolean}[]} subcategories
 */
export function catalogTree(categories, subcategories) {
  const subs = Array.isArray(subcategories) ? subcategories : [];
  return [...(Array.isArray(categories) ? categories : [])].sort(activeFirst).map((c) => ({
    ...c,
    subs: subs.filter((s) => s.categoryId === c.id).sort(activeFirst),
  }));
}

/**
 * Validate a new or changed name against its siblings (other categories, or the other
 * subcategories of the same category). Case and surrounding spaces do not make a new name.
 * @param {string} input
 * @param {{id?: string, name: string}[]} siblings
 * @param {{selfId?: string, what?: string}} [opts] selfId: the item being renamed
 * @returns {{ok: true, name: string} | {ok: false, error: string}}
 */
export function checkName(input, siblings, { selfId, what = 'category' } = {}) {
  const name = String(input ?? '').trim();
  if (!name) return { ok: false, error: 'Enter a name.' };
  if (name.length > NAME_MAX) return { ok: false, error: `Keep the name to ${NAME_MAX} characters or fewer.` };
  const clash = (siblings || []).find((s) => s.id !== selfId && key(s.name) === key(name));
  if (clash) return { ok: false, error: `There is already a ${what} called ${clash.name}.` };
  return { ok: true, name };
}
