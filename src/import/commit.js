// Saves a confirmed statement import (spec 7.3, 7.4). Writes happen in batches of at most
// BATCH_LIMIT operations (Firestore allows 500 per batch), in this order:
//   1. the expense batches: every new doc carries importId and refKey from its first write, and a
//      merge (an unlinked manual expense matched to a statement row) only adds refKey + importId
//      to that manual doc, so no second document is created;
//   2. the imports/{importId} summary, last, with the final counts.
// A failure part-way leaves only complete, deduplicable rows behind: ImportCommitError says how
// many were saved, and importing the same file again skips them (planImport on refKey) and
// saves the rest. The summary exists only once every row is in.
import { firestoreHandle } from '../db.js';

export const BATCH_LIMIT = 450;
const TYPES = ['expense', 'income', 'transfer'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ImportCommitError extends Error {
  /** @param {number} saved rows written (new docs plus merges) @param {number} total @param {unknown} cause */
  constructor(saved, total, cause) {
    const code = /** @type {any} */ (cause)?.code || /** @type {any} */ (cause)?.message || 'error';
    super(`Saved ${saved} of ${total} rows (${code}). Import the same file again to save the rest: rows already saved are skipped.`);
    this.name = 'ImportCommitError';
    this.saved = saved;
    this.total = total;
    this.cause = cause;
  }
}

/**
 * @typedef {{refKey: string, date: string, amountPaise: number, type: 'expense'|'income'|'transfer',
 *   categoryId: string, subcategoryId?: string, merchant?: string, visibility?: 'private'|'shared'}} ImportRow
 */

/** Throws (before anything is written) when a row could never pass the rules. */
function validate(toAdd, merges) {
  toAdd.forEach((r, i) => {
    const merged = merges.has(i);
    const ok = r && typeof r.refKey === 'string' && r.refKey
      && (merged || (DATE_RE.test(r.date) && Number.isSafeInteger(r.amountPaise) && r.amountPaise > 0
        && TYPES.includes(r.type) && typeof r.categoryId === 'string' && r.categoryId));
    if (!ok) throw new Error(`Import row ${i + 1} is incomplete (date, amount, type, category and refKey are required)`);
  });
  for (const [i, id] of merges) {
    if (!Number.isInteger(i) || i < 0 || i >= toAdd.length || typeof id !== 'string' || !id) {
      throw new Error(`Merge for row ${i + 1} is invalid`);
    }
  }
}

/**
 * @param {string} hid
 * @param {string} uid the signed-in user (owner of every written row)
 * @param {string} fileName shown in the import history
 * @param {ImportRow[]} toAdd rows to save; refKey is planImport's, never recomputed here
 * @param {Map<number, string>} merges index into toAdd -> id of the caller's manual expense
 * @param {{rowCount?: number, skippedDuplicates?: number, bank?: string}} [summary]
 * @param {{onBatch?: (ops: number) => void}} [opts] onBatch is told each committed batch's size
 * @returns {Promise<{importId: string}>}
 */
export async function commitImport(hid, uid, fileName, toAdd, merges = new Map(), summary = {}, opts = {}) {
  const { fs, db } = firestoreHandle();
  if (!uid) throw new Error('commitImport needs the signed-in uid');
  const rows = Array.isArray(toAdd) ? toAdd : [];
  validate(rows, merges);

  const col = (name) => fs.collection(db, 'households', hid, name);
  const importId = fs.doc(col('imports')).id;

  // Never overwrite another import's key: a merge target that is already linked (it gained a
  // refKey since the preview, e.g. from another tab) stops the import before anything is written.
  // A missing target is left to the batch, which then fails and is reported like any write error.
  let targets;
  try {
    targets = await Promise.all([...merges].map(async ([i, id]) => [i, await fs.getDoc(fs.doc(db, 'households', hid, 'expenses', id))]));
  } catch (e) {
    throw new ImportCommitError(0, rows.length, e);
  }
  for (const [i, snap] of targets) {
    if (snap.exists() && snap.data().refKey) {
      throw new Error(`Row ${i + 1}: the entry it would be linked to is already linked to an import. Nothing was saved; refresh the preview and try again.`);
    }
  }
  let defaultVisibility = 'private';
  if (rows.some((r, i) => !merges.has(i) && !r.visibility)) {
    try {
      const m = await fs.getDoc(fs.doc(db, 'households', hid, 'members', uid));
      if (m.exists() && m.data().defaultVisibility === 'shared') defaultVisibility = 'shared';
    } catch (e) {
      throw new ImportCommitError(0, rows.length, e);
    }
  }

  const now = Date.now();
  const ops = rows.map((r, i) => {
    if (merges.has(i)) {
      return { ref: fs.doc(db, 'households', hid, 'expenses', merges.get(i)), update: { refKey: r.refKey, importId, updatedAt: now } };
    }
    const data = {
      type: r.type, amountPaise: r.amountPaise, date: r.date, categoryId: r.categoryId,
      visibility: r.visibility === 'shared' || r.visibility === 'private' ? r.visibility : defaultVisibility,
      ownerUid: uid, source: 'import', importId, refKey: r.refKey, createdAt: now, updatedAt: now,
    };
    if (r.subcategoryId) data.subcategoryId = r.subcategoryId;
    if (r.merchant) data.merchant = String(r.merchant).slice(0, 120);
    return { ref: fs.doc(col('expenses')), set: data };
  });

  let saved = 0;
  for (let start = 0; start < ops.length; start += BATCH_LIMIT) {
    const chunk = ops.slice(start, start + BATCH_LIMIT);
    const batch = fs.writeBatch(db);
    for (const op of chunk) {
      if (op.set) batch.set(op.ref, op.set);
      else batch.update(op.ref, op.update);
    }
    try {
      await batch.commit();
    } catch (e) {
      throw new ImportCommitError(saved, rows.length, e);
    }
    saved += chunk.length;
    opts.onBatch?.(chunk.length);
  }

  const mergedCount = merges.size;
  const record = {
    ownerUid: uid,
    fileName: String(fileName || '').slice(0, 200),
    bank: summary.bank || 'SBI',
    rowCount: Number.isInteger(summary.rowCount) ? summary.rowCount : rows.length,
    addedCount: rows.length - mergedCount,
    mergedCount,
    skippedDuplicates: Number.isInteger(summary.skippedDuplicates) ? summary.skippedDuplicates : 0,
    createdAt: now,
  };
  try {
    const last = fs.writeBatch(db);
    last.set(fs.doc(db, 'households', hid, 'imports', importId), record);
    await last.commit();
  } catch (e) {
    throw new ImportCommitError(saved, rows.length, e);
  }
  opts.onBatch?.(1);
  return { importId };
}
