// Dates are local 'YYYY-MM-DD' strings. Never toISOString()/UTC for grouping.

const pad = (n) => String(n).padStart(2, '0');

function fmt(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function build(day, month, year) {
  if (year < 100) year += 2000;
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return fmt(d);
}

export function parseStatementDate(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim();
  let m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/.exec(s);
  if (m) return build(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-,]*(\d{4}|\d{2})$/.exec(s);
  if (m) {
    const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mi < 0) return null;
    return build(Number(m[1]), mi + 1, Number(m[3]));
  }
  return null;
}

export function todayLocal(now = new Date()) {
  return fmt(now);
}

export function periodRange(kind, anchor) {
  const a = parseISO(anchor);
  const y = a.getFullYear();
  const mo = a.getMonth();
  if (kind === 'week') {
    const back = (a.getDay() + 6) % 7; // Monday = 0
    return {
      start: fmt(new Date(y, mo, a.getDate() - back)),
      end: fmt(new Date(y, mo, a.getDate() - back + 6)),
    };
  }
  if (kind === 'month') {
    return { start: fmt(new Date(y, mo, 1)), end: fmt(new Date(y, mo + 1, 0)) };
  }
  if (kind === 'year') {
    return { start: fmt(new Date(y, 0, 1)), end: fmt(new Date(y, 11, 31)) };
  }
  throw new Error(`Unknown period kind: ${kind}`);
}

export function shiftPeriod(kind, anchor, delta) {
  const a = parseISO(anchor);
  const y = a.getFullYear();
  const mo = a.getMonth();
  const d = a.getDate();
  if (kind === 'week') return fmt(new Date(y, mo, d + 7 * delta));
  if (kind === 'month' || kind === 'year') {
    const months = kind === 'month' ? delta : delta * 12;
    const lastDay = new Date(y, mo + months + 1, 0).getDate();
    return fmt(new Date(y, mo + months, Math.min(d, lastDay)));
  }
  throw new Error(`Unknown period kind: ${kind}`);
}
