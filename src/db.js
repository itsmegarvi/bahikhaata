// Firestore access for Spendmark.
//
// This module takes the Firestore functions as an argument (initDb) instead of importing
// them, so the same code runs in the browser with the vendored SDK (src/app.js passes
// vendor/firebase/<v>/firebase-firestore.js) and in Node emulator tests with the npm
// `firebase/firestore` package (tests/rules/*.test.js).

import { starterCategories } from './seed.js';

/**
 * @typedef {Object} ExpenseInput
 * @property {'expense'|'income'|'transfer'} type
 * @property {number} amountPaise integer paise, > 0
 * @property {string} date YYYY-MM-DD
 * @property {string} categoryId
 * @property {string} [subcategoryId]
 * @property {string} [merchant]
 * @property {string} [note]
 * @property {'private'|'shared'} visibility
 *
 * @typedef {ExpenseInput & {id: string, ownerUid: string, source: 'manual'|'import',
 *   refKey?: string, importId?: string, deleted?: boolean,
 *   createdAt: number, updatedAt: number}} Expense  createdAt/updatedAt are epoch ms
 *
 * @typedef {{id?: string, name: string, icon?: string, color?: string,
 *   kind: 'expense'|'income'|'transfer', archived?: boolean}} Category
 * @typedef {{id?: string, categoryId: string, name: string, archived?: boolean}} Subcategory
 */

let fs = null; // the Firestore modular API: { doc, getDoc, ... }
let currentDb = null; // a Firestore instance

export function initDb(firestoreApi, firestore) {
  fs = firestoreApi;
  currentDb = firestore;
}

function requireDb() {
  if (!fs || !currentDb) throw new Error('initDb() must be called before using src/db.js');
}

function displayNameOf(user) {
  const name = (user.displayName || '').trim();
  if (name) return name;
  const local = (user.email || '').split('@')[0].trim();
  return local || 'Me';
}

function requireServer(snap) {
  if (snap.metadata.fromCache) {
    const err = new Error('Offline: cannot finish household setup until back online');
    err.code = 'unavailable';
    throw err;
  }
}

const newMember = (user, role) => ({
  displayName: displayNameOf(user),
  defaultVisibility: 'private', // expenses default to private (spec section 9)
  role,
});

// Find the user's household, joining by invite or creating one when there is none.
// Order (each step only when the previous found nothing):
//   1. users/{uid} pointer -> members/{uid} in that household -> its role.
//   2. An invite for the user's verified, lowercased email -> join as 'member': create
//      members/{uid}, delete the invite (single-use) and write the pointer in one commit.
//   3. Create a new household with the user as admin, in one commit.
// Steps 2 and 3 run in a transaction that re-reads the pointer, so two tabs or devices
// signing in at the same moment end up in ONE household: the loser's transaction retries,
// sees the winner's pointer and returns that household instead of writing.
// "Not found" only counts when the server said so, the invite query is read from the
// server, and transactions always go to the server, so an offline device never joins or
// creates a stray household: it throws instead, and the caller falls back to its cached hid.
export async function ensureHousehold(user) {
  requireDb();
  // Capture the client for this call, so a later initDb() never mixes instances mid-call.
  const db = currentDb;
  const { doc, getDoc, getDocFromServer, getDocsFromServer, collection, collectionGroup, query, where, limit, runTransaction } = fs;
  const uid = user.uid;
  const pointerRef = doc(db, 'users', uid);
  const memberRef = (hid) => doc(db, 'households', hid, 'members', uid);

  // 1. Existing membership via the pointer (fast path, no transaction).
  // getDoc serves from the local cache when offline, so a returning user starts offline.
  const pointer = await getDoc(pointerRef);
  if (!pointer.exists()) requireServer(pointer);
  else {
    const { hid } = pointer.data();
    const member = await getDoc(memberRef(hid));
    if (member.exists()) return { hid, role: member.data().role };
    requireServer(member);
    // Stale pointer (the admin removed this member): fall through and overwrite it.
  }

  // 2a. Look for an invite. The rules only let a verified email read or consume one.
  // Collection-group queries cannot run inside a transaction, so this stays outside; the
  // transaction re-reads the invite doc itself before consuming it.
  let inviteRef = null;
  if (user.emailVerified && user.email) {
    const email = user.email.toLowerCase();
    const invites = await getDocsFromServer(
      query(collectionGroup(db, 'invites'), where('email', '==', email), limit(1)),
    );
    if (!invites.empty) inviteRef = invites.docs[0].ref;
  }

  // New household id, chosen once so transaction retries do not mint more ids.
  const householdRef = doc(collection(db, 'households'));

  // A racing join can be rejected outright rather than retried: when the other call has
  // already consumed the invite, the rules deny this commit (no invite left). In that case
  // the other call has joined for us, so read the result it wrote.
  const recoverFromDeniedJoin = async (err) => {
    if (err?.code !== 'permission-denied' || !inviteRef) throw err;
    const p = await getDocFromServer(pointerRef);
    if (!p.exists()) throw err;
    const { hid } = p.data();
    const m = await getDocFromServer(memberRef(hid));
    if (!m.exists()) throw err;
    return { hid, role: m.data().role };
  };

  return runTransaction(db, async (tx) => {
    // Re-check the pointer: another tab or device may have joined or created meanwhile.
    const current = await tx.get(pointerRef);
    if (current.exists()) {
      const { hid } = current.data();
      const member = await tx.get(memberRef(hid));
      if (member.exists()) return { hid, role: member.data().role };
    }

    // 2b. Join by invite, if it is still there.
    if (inviteRef) {
      const inv = await tx.get(inviteRef);
      if (inv.exists()) {
        const { hid } = inv.data();
        tx.set(memberRef(hid), newMember(user, 'member'));
        tx.delete(inviteRef);
        tx.set(pointerRef, { hid });
        return { hid, role: 'member' };
      }
    }

    // 3. New household, this user as admin.
    const hid = householdRef.id;
    tx.set(householdRef, { adminUid: uid, name: 'Home', createdAt: Date.now() });
    tx.set(memberRef(hid), newMember(user, 'admin'));
    tx.set(pointerRef, { hid });
    return { hid, role: 'admin' };
  }).catch(recoverFromDeniedJoin);
}

/* ---------------- expenses ---------------- */

const EXPENSE_FIELDS = ['type', 'amountPaise', 'date', 'categoryId', 'subcategoryId', 'merchant', 'note', 'visibility'];

// Keep only whitelisted fields and drop undefined (Firestore rejects undefined values).
// ownerUid, source, refKey, importId and createdAt are never taken from the caller.
function pickDefined(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

const colRef = (hid, name) => fs.collection(currentDb, 'households', hid, name);
const docRef = (hid, name, id) => fs.doc(currentDb, 'households', hid, name, id);
const withIds = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

// `uid` is the signed-in user's uid (src/db.js has no access to auth state). It is stamped as
// ownerUid and used to read members/{uid}.defaultVisibility when e.visibility is omitted.
/** @param {string} hid @param {Partial<ExpenseInput>} e @param {string} uid @returns {Promise<string>} */
export async function addExpense(hid, e, uid) {
  requireDb();
  if (!uid) throw new Error('addExpense needs the signed-in uid');
  const data = pickDefined(e, EXPENSE_FIELDS);
  if (!data.visibility) {
    const m = await fs.getDoc(docRef(hid, 'members', uid));
    data.visibility = m.exists() && m.data().defaultVisibility === 'shared' ? 'shared' : 'private';
  }
  const now = Date.now();
  const ref = await fs.addDoc(colRef(hid, 'expenses'), {
    ...data, ownerUid: uid, source: 'manual', createdAt: now, updatedAt: now,
  });
  return ref.id;
}

const CLEARABLE_FIELDS = ['subcategoryId', 'merchant', 'note'];

// A null value clears that field (Firestore deleteField()), so the edit form can remove a
// note, merchant or subcategory. Only those optional fields can be cleared.
/** @param {string} hid @param {string} id @param {Partial<ExpenseInput>} patch */
export async function updateExpense(hid, id, patch) {
  requireDb();
  const data = pickDefined(patch, EXPENSE_FIELDS);
  for (const [k, v] of Object.entries(data)) {
    if (v !== null) continue;
    if (!CLEARABLE_FIELDS.includes(k)) throw new Error(`${k} cannot be cleared`);
    data[k] = fs.deleteField();
  }
  await fs.updateDoc(docRef(hid, 'expenses', id), { ...data, updatedAt: Date.now() });
}

// A row with a refKey (an imported row, or a manual entry merged with a statement row) keeps a
// tombstone (deleted: true plus its refKey) so re-importing the same statement does not bring it
// back (spec 7.4); any other expense is hard-deleted.
// A caller that already holds the row passes it (or 'import' / 'manual' when it knows the row has
// a refKey / has none) to skip the read. The write is then queued synchronously, so an immediate
// restoreExpense (undo) is applied after it, in order.
const keepsTombstone = (row) => Boolean(row) && (row.source === 'import' || (typeof row.refKey === 'string' && row.refKey !== ''));

/** @param {string} hid @param {string} id @param {Expense | 'manual' | 'import'} [known] */
export async function deleteExpense(hid, id, known) {
  requireDb();
  const ref = docRef(hid, 'expenses', id);
  let tombstone;
  if (known && typeof known === 'object') tombstone = keepsTombstone(known);
  else if (known === 'import' || known === 'manual') tombstone = known === 'import';
  else {
    const snap = await fs.getDoc(ref);
    tombstone = snap.exists() && keepsTombstone(snap.data());
  }
  if (tombstone) {
    await fs.updateDoc(ref, { deleted: true, updatedAt: Date.now() });
  } else {
    await fs.deleteDoc(ref);
  }
}

// Undo for deleteExpense. `row` is the expense as a listener delivered it (with its id). A
// manual row is written back under the same id with its original owner, source and createdAt
// (the rules still require ownerUid == the caller); a tombstoned row (imported, or merged and so
// carrying a refKey) loses its tombstone.
/** @param {string} hid @param {Expense} row */
export async function restoreExpense(hid, row) {
  requireDb();
  const ref = docRef(hid, 'expenses', row.id);
  if (keepsTombstone(row)) {
    await fs.updateDoc(ref, { deleted: fs.deleteField(), updatedAt: Date.now() });
    return;
  }
  const data = pickDefined(row, [...EXPENSE_FIELDS, 'ownerUid', 'source', 'refKey', 'importId', 'createdAt']);
  await fs.setDoc(ref, { ...data, updatedAt: Date.now() });
}

// One of the three query shapes the rules allow (rules are not filters):
//   'mine' ownerUid == uid, 'shared' visibility == 'shared', 'everyone' unfiltered (admin only).
// A denied query (e.g. 'everyone' as a non-admin) arrives through onError, not as a throw.
// Tombstoned rows (deleted: true) are not delivered. Returns the unsubscribe function.
/** @param {string} hid @param {'mine'|'shared'|'everyone'} scope @param {string} uid
 *  @param {(rows: Expense[]) => void} cb @param {(err: Error) => void} [onError] */
export function listenExpenses(hid, scope, uid, cb, onError = (err) => console.error('listenExpenses', err)) {
  requireDb();
  const { query, where, onSnapshot } = fs;
  const col = colRef(hid, 'expenses');
  let q;
  if (scope === 'mine') q = query(col, where('ownerUid', '==', uid));
  else if (scope === 'shared') q = query(col, where('visibility', '==', 'shared'));
  else if (scope === 'everyone') q = col;
  else throw new Error(`Unknown expense scope: ${scope}`);
  return onSnapshot(q, (snap) => cb(withIds(snap).filter((r) => !r.deleted)), onError);
}

/* ---------------- members ---------------- */

// The signed-in member's own doc ({displayName, defaultVisibility, role}), or null when missing.
// Returns the unsubscribe function.
export function listenMember(hid, uid, cb, onError = (err) => console.error('listenMember', err)) {
  requireDb();
  return fs.onSnapshot(docRef(hid, 'members', uid), (snap) => cb(snap.exists() ? snap.data() : null), onError);
}

// The member's own setting (spec 9): applied to new expenses they add or import.
/** @param {string} hid @param {string} uid @param {'private'|'shared'} v */
export async function setDefaultVisibility(hid, uid, v) {
  requireDb();
  if (v !== 'private' && v !== 'shared') throw new Error(`Default visibility must be private or shared, not ${v}`);
  await fs.updateDoc(docRef(hid, 'members', uid), { defaultVisibility: v });
}

/* ---------------- family (admin only: the rules deny these to members) ---------------- */

// All members of the household, as [{uid, displayName, role, defaultVisibility}] (merchant
// rules left out). Admin only. Returns the unsubscribe function.
export function listMembers(hid, cb, onError = (err) => console.error('listMembers', err)) {
  requireDb();
  return fs.onSnapshot(colRef(hid, 'members'), (snap) => cb(snap.docs.map((d) => {
    const { displayName, role, defaultVisibility } = d.data();
    return { uid: d.id, displayName, role, defaultVisibility };
  })), onError);
}

// The admin removes a member: their members doc goes, so they lose access at once. Their past
// expenses stay in the household (the admin still reads them). Rejoining needs a fresh invite.
export async function removeMember(hid, uid) {
  requireDb();
  await fs.deleteDoc(docRef(hid, 'members', uid));
}

// Pending invites ([{email, hid, invitedBy, createdAt}], oldest first). Invites are single-use:
// joining deletes one, so every doc here is still pending. Returns the unsubscribe function.
export function listInvites(hid, cb, onError = (err) => console.error('listInvites', err)) {
  requireDb();
  return fs.onSnapshot(colRef(hid, 'invites'), (snap) => cb(
    snap.docs.map((d) => d.data()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
  ), onError);
}

// Invite the Google account with this email (lowercased: invite ids are the lowercased email).
// Resolves {status: 'invited'|'already-invited', email}; an existing invite is left untouched.
// Runs in a transaction (server only), which also reads the household's adminUid for invitedBy.
/** @param {string} hid @param {string} email */
export async function inviteMember(hid, email) {
  requireDb();
  const clean = String(email ?? '').trim().toLowerCase();
  if (!clean || clean.includes('/')) throw new Error('inviteMember needs an email address');
  const db = currentDb;
  const ref = fs.doc(db, 'households', hid, 'invites', clean);
  return fs.runTransaction(db, async (tx) => {
    const household = await tx.get(fs.doc(db, 'households', hid));
    if (!household.exists()) throw new Error('No such household');
    const existing = await tx.get(ref);
    if (existing.exists()) return { status: 'already-invited', email: clean };
    tx.set(ref, { email: clean, hid, invitedBy: household.data().adminUid, createdAt: Date.now() });
    return { status: 'invited', email: clean };
  });
}

/** @param {string} hid @param {string} email */
export async function revokeInvite(hid, email) {
  requireDb();
  await fs.deleteDoc(docRef(hid, 'invites', String(email ?? '').trim().toLowerCase()));
}

/* ---------------- statement import ---------------- */

// The Firestore API and instance, for src/import/commit.js (batched import writes).
export function firestoreHandle() {
  requireDb();
  return { fs, db: currentDb };
}

// All of the caller's own expenses, tombstones (deleted: true) included, read once. Only the
// 'mine' query shape: the rules forbid reading other members' private rows.
/** @param {string} hid @param {string} uid @returns {Promise<Expense[]>} */
export async function loadOwnExpenses(hid, uid) {
  requireDb();
  const snap = await fs.getDocs(fs.query(colRef(hid, 'expenses'), fs.where('ownerUid', '==', uid)));
  return withIds(snap);
}

// The refKeys planImport must treat as known (dedupe.js): the caller's imported and merged rows,
// live or tombstoned. listenExpenses hides tombstones, so it cannot be used for this.
/** @param {Expense[]} rows @returns {{refKey: string, deleted?: boolean}[]} */
export const importKeysOf = (rows) => rows
  .filter((r) => typeof r.refKey === 'string' && r.refKey)
  .map((r) => (r.deleted ? { refKey: r.refKey, deleted: true } : { refKey: r.refKey }));

/** @param {string} hid @param {string} uid @returns {Promise<{refKey: string, deleted?: boolean}[]>} */
export async function loadImportKeys(hid, uid) {
  return importKeysOf(await loadOwnExpenses(hid, uid));
}

// Merchant rules live in members/{uid}.rules (spec 6, 7.4), newest first: applyRules takes the
// first match, so the latest decision for a merchant wins. One rule per match text (compared
// case-insensitively); at most MAX_RULES, so the members doc stays far below Firestore's 1 MiB.
export const MAX_RULES = 300;
const MAX_MATCH = 80;
const RULE_TYPES = ['expense', 'income', 'transfer'];

/** @returns {import('./import/rules.js').Rule | null} */
function cleanRule(r) {
  if (!r || typeof r !== 'object') return null;
  const match = typeof r.match === 'string' ? r.match.trim() : '';
  if (!match || match.length > MAX_MATCH) return null;
  if (typeof r.categoryId !== 'string' || !r.categoryId) return null;
  const out = { match, categoryId: r.categoryId };
  if (r.subcategoryId !== undefined && r.subcategoryId !== null) {
    if (typeof r.subcategoryId !== 'string' || !r.subcategoryId) return null;
    out.subcategoryId = r.subcategoryId;
  }
  if (r.type !== undefined && r.type !== null) {
    if (!RULE_TYPES.includes(r.type)) return null;
    out.type = r.type;
  }
  return out;
}

/** The member's rules ([] when there are none); malformed stored entries are dropped. */
export async function loadRules(hid, uid) {
  requireDb();
  const snap = await fs.getDoc(docRef(hid, 'members', uid));
  const list = snap.exists() ? snap.data().rules : null;
  return Array.isArray(list) ? list.map(cleanRule).filter(Boolean) : [];
}

// Adds (or replaces, same match text) one rule at the front, in a transaction so two tabs never
// drop each other's rules. Resolves with the new list. Needs the server (transactions do).
/** @param {string} hid @param {string} uid @param {import('./import/rules.js').Rule} rule */
export async function saveRule(hid, uid, rule) {
  requireDb();
  const clean = cleanRule(rule);
  if (!clean) throw new Error('Invalid rule: it needs a match text (up to 80 characters) and a category');
  const ref = docRef(hid, 'members', uid);
  return fs.runTransaction(currentDb, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('No member profile to save the rule in');
    const stored = snap.data().rules;
    const key = clean.match.toLowerCase();
    const rest = (Array.isArray(stored) ? stored.map(cleanRule).filter(Boolean) : [])
      .filter((r) => r.match.toLowerCase() !== key);
    if (rest.length >= MAX_RULES) throw new Error('Too many rules (' + MAX_RULES + '): remove some before adding more');
    const rules = [clean, ...rest];
    tx.update(ref, { rules });
    return rules;
  });
}

/* ---------------- categories and subcategories ---------------- */

function listenCollection(hid, name, cb, onError) {
  requireDb();
  return fs.onSnapshot(colRef(hid, name), (snap) => cb(withIds(snap)), onError || ((err) => console.error(name, err)));
}

// Create (no id) or merge-update (id given). Returns the id. Rules need name, kind and
// archived on the resulting doc, so new ones default to archived: false.
async function saveInCollection(hid, name, item, fields) {
  requireDb();
  const { id, ...rest } = item;
  const data = pickDefined(rest, fields);
  if (id) {
    await fs.setDoc(docRef(hid, name, id), data, { merge: true });
    return id;
  }
  return (await fs.addDoc(colRef(hid, name), { archived: false, ...data })).id;
}

export const listenCategories = (hid, cb, onError) => listenCollection(hid, 'categories', cb, onError);
export const saveCategory = (hid, cat) => saveInCollection(hid, 'categories', cat, ['name', 'icon', 'color', 'kind', 'archived']);
export async function archiveCategory(hid, id) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'categories', id), { archived: true });
}

export const listenSubcategories = (hid, cb, onError) => listenCollection(hid, 'subcategories', cb, onError);
export const saveSubcategory = (hid, sub) => saveInCollection(hid, 'subcategories', sub, ['categoryId', 'name', 'archived']);
export async function archiveSubcategory(hid, id) {
  requireDb();
  await fs.updateDoc(docRef(hid, 'subcategories', id), { archived: true });
}

// Seed the starter categories once per household. Runs in a transaction that checks and sets
// households/{hid}.categoriesSeeded, so two tabs or devices seed exactly once. It cannot sit
// inside ensureHousehold's creating transaction: the categories rules check isMember() against
// the state before the write, and the admin's members doc is created in that same commit.
// Admin-only in practice (the household doc update rule). Resolves true when it seeded.
export async function seedStarterCategories(hid) {
  requireDb();
  const db = currentDb;
  const { runTransaction, doc, collection } = fs;
  const hRef = doc(db, 'households', hid);
  return runTransaction(db, async (tx) => {
    const h = await tx.get(hRef);
    if (!h.exists() || h.data().categoriesSeeded) return false;
    for (const { category, subs } of starterCategories()) {
      const cRef = doc(collection(db, 'households', hid, 'categories'));
      tx.set(cRef, category);
      for (const name of subs) {
        tx.set(doc(collection(db, 'households', hid, 'subcategories')), { categoryId: cRef.id, name, archived: false });
      }
    }
    tx.update(hRef, { categoriesSeeded: true });
    return true;
  });
}
