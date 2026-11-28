// Heuristic merchant / VPA extraction from bank narrations (pure, no I/O).
//
// The SBI UPI shape below is an UNVERIFIED GUESS until checked against a real statement
// (spec 7.4). Add new shapes to PATTERNS; the first pattern whose regex matches decides.
// Anything unrecognised yields {merchant: null, vpa: null}; we never guess from non-UPI text.

const VPA_RE = /^[a-z0-9._-]+@[a-z0-9._-]+$/i;

/** Upper-case, trim and collapse whitespace; '' becomes null. */
function cleanName(s) {
  const out = String(s).replace(/\s+/g, ' ').trim().toUpperCase();
  return out || null;
}

/** First segment that looks like `name@handle`, lower-cased, else null. */
function findVpa(segments) {
  for (const seg of segments) {
    const s = seg.trim();
    if (VPA_RE.test(s)) return s.toLowerCase();
  }
  return null;
}

/**
 * Ordered list of recognised narration shapes. `extract` receives the regex match and returns
 * {merchant, vpa}.
 * @type {{name: string, re: RegExp, extract: (m: RegExpMatchArray) => {merchant: string|null, vpa: string|null}}[]}
 */
const PATTERNS = [
  {
    // [TO TRANSFER-|BY TRANSFER-]UPI/DR|CR/<12-digit ref>/<payee>/<bank>/<vpa>[/<remark>]
    name: 'sbi-upi',
    re: /^\s*(?:(?:TO|BY)\s+TRANSFER\s*-\s*)?UPI\/(?:DR|CR)\/(\d{12})\/(.*)$/i,
    extract(m) {
      const [payee = '', ...rest] = m[2].split('/');
      return { merchant: cleanName(payee), vpa: findVpa(rest) };
    },
  },
];

/**
 * @param {string} details bank narration
 * @returns {{merchant: string | null, vpa: string | null}}
 */
export function extractMerchant(details) {
  if (typeof details !== 'string') return { merchant: null, vpa: null };
  for (const p of PATTERNS) {
    const m = details.match(p.re);
    if (m) return p.extract(m);
  }
  return { merchant: null, vpa: null };
}
