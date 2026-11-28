// Money is always integer paise. Never floats.

const AMOUNT_RE = /^(?:rs\.?|inr|₹)?\s*(\d[\d,]*)(?:\.(\d{1,2}))?\s*(cr|dr)?$/i;

export function parseAmount(text) {
  if (typeof text !== 'string') return null;
  const m = AMOUNT_RE.exec(text.trim());
  if (!m) return null;
  const rupees = m[1].replace(/,/g, '');
  const paise = Number(rupees) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  const side = m[3] ? m[3].toLowerCase() : null;
  return { paise, side };
}

const inr = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatRupees(paise) {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  // Format whole rupees and fraction separately so no float division is involved.
  const grouped = inr.format(whole).replace(/\.00$/, '');
  return `${sign}₹${grouped}.${frac}`;
}
