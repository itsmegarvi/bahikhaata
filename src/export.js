// Export: CSV and JSON text for the user's own expenses. Pure functions; the download itself
// lives in src/app.js. Nothing here touches the network.

const HEADER = ['date', 'type', 'amount', 'category', 'subcategory', 'merchant', 'note', 'visibility'];

// Rupees with exactly two decimals from integer paise, no float math. Never negative: the
// type column carries the direction.
export function formatPaise(paise) {
  const abs = Math.abs(paise);
  return `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// R14: a text cell that starts with one of these is read as a formula by spreadsheets.
const FORMULA_START = /^[=+\-@\t\r]/;

function csvField(value) {
  let s = value == null ? '' : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const live = (expenses) => expenses.filter((e) => !e.deleted);

// One trailing newline after the last row (an empty export is the header plus a newline).
export function toCsv(expenses, cats, subs) {
  const catName = new Map(cats.map((c) => [c.id, c.name]));
  const subName = new Map(subs.map((s) => [s.id, s.name]));
  const rows = live(expenses)
    .slice()
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((e) => [
      e.date,
      e.type,
      formatPaise(e.amountPaise),
      csvField(catName.get(e.categoryId)),
      csvField(subName.get(e.subcategoryId)),
      csvField(e.merchant),
      csvField(e.note),
      e.visibility,
    ].join(','));
  return [HEADER.join(','), ...rows].join('\n') + '\n';
}

export function toJson(expenses) {
  return JSON.stringify(live(expenses), null, 2);
}
