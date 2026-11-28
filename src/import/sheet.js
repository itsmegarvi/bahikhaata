// CSV / XLSX / XLS statements read on the device with the vendored SheetJS build (no network).
// Values are read raw, never locale-formatted: an Excel date cell arrives as its serial NUMBER
// (normalise.js converts serials), and a CSV is parsed as plain text (SheetJS's `raw` read
// option), so `01/11/2026` stays that string instead of becoming a US-style 11 January serial.

export const SHEETJS_VERSION = '0.20.3';
const VENDOR = `../../vendor/sheetjs/${SHEETJS_VERSION}/xlsx.mjs`;

let vendored;
/** Lazily load the vendored SheetJS module (only when a spreadsheet is imported). */
export function loadSheetJs() {
  vendored ??= import(new URL(VENDOR, import.meta.url).href);
  return vendored;
}

/**
 * Every sheet of the file as a matrix of cells ('' for empty), in sheet order.
 * @param {any} XLSX the SheetJS module
 * @param {Uint8Array | ArrayBuffer} bytes
 * @param {'csv' | 'sheet'} kind
 * @returns {(string | number)[][][]}
 */
export function matricesFromFile(XLSX, bytes, kind) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const wb = kind === 'csv'
    ? XLSX.read(new TextDecoder('utf-8').decode(data).replace(/^﻿/, ''), { type: 'string', raw: true, cellDates: false })
    : XLSX.read(data, { type: 'array', cellDates: false, cellHTML: false, cellFormula: false });
  return wb.SheetNames.map((name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '', blankrows: false }));
}
