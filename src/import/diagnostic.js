// Layout-only parse diagnostic: describes where text sits on each statement page without
// revealing any of it, so the owner can share a failing statement's layout safely. Pure.

import { cleanText, labelId } from './headers.js';
import { groupLines } from './tableParser.js';

/** @typedef {import('./types.js').Item} Item */

const FIRST_LINE = 'Bahikhaata layout diagnostic (digits=9, letters=a, header labels kept)';

/**
 * Allowlist: only ASCII space/punctuation/symbols and currency symbols survive. Letters and the
 * marks that spell them become `a`, numbers `9`, and every other character (enclosed or
 * regional-indicator letters, tag and zero-width characters, controls, lone surrogates) `?`,
 * one per code point.
 */
const maskChar = (c) => {
  if (/[\p{L}\p{M}]/u.test(c)) return 'a';
  if (/\p{N}/u.test(c)) return '9';
  return /^[\x20-\x7e]$/.test(c) || /\p{Sc}/u.test(c) ? c : '?';
};
const mask = (text) => Array.from(text, maskChar).join('');

/**
 * Text kept as typed: the whole item is a recognised header label. Printable ASCII only, so a
 * lookalike letter (Kelvin sign) that case-folds into a label cannot smuggle itself through.
 */
const isHeaderLabel = (text) => /^[\x20-\x7e]+$/.test(text) && labelId(text) !== null;

const num = (n) => {
  const s = n.toFixed(1);
  return s === '-0.0' ? '0.0' : s;
};

/**
 * @param {Item[]} items
 * @returns {string}
 */
export function layoutDiagnostic(items) {
  /** @type {{page: number, x: number, y: number, w?: number, text: string}[]} */
  const kept = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    const text = cleanText(it.text);
    if (!text || !Number.isFinite(it.x) || !Number.isFinite(it.y)) continue;
    const page = Number.isFinite(it.page) ? Math.trunc(it.page) : 1;
    kept.push({ page, x: it.x, y: it.y, ...(Number.isFinite(it.w) ? { w: it.w } : {}), text });
  }
  kept.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);

  const rows = groupLines(kept).map((line) => {
    const cells = line.items.map((i) => {
      const shown = isHeaderLabel(i.text) ? i.text : mask(i.text);
      return `x=${num(i.x)}${i.w === undefined ? '' : ` w=${num(i.w)}`} ${shown}`;
    });
    return `p${Math.trunc(line.page)} y=${num(line.y)} | ${cells.join(' | ')}`;
  });
  const pages = new Set(kept.map((i) => i.page)).size;
  return [FIRST_LINE, ...rows, `${kept.length} items, ${pages} pages`].join('\n');
}
